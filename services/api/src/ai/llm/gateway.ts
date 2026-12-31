import type { AppConfig } from '../../config/env.js';
import { ServiceUnavailableError } from '../../domain/errors.js';
import { logInfo, logWarn } from '../../middleware/logger.js';
import {
  aiEstimatedCostUsdTotal,
  aiLatencySeconds,
  aiRequestsTotal,
  aiTokensTotal,
} from '../../middleware/metrics.js';
import { redactSensitiveData } from '../security/guard.js';
import { PromptLoader } from './promptLoader.js';

export interface LlmContextChunk {
  sourceId: string;
  sourceType?: string;
  title: string;
  content: string;
  similarity?: number;
}

export interface LlmGenerateRequest {
  orgId: string;
  promptId: string;
  variables: Record<string, string>;
  contextChunks?: LlmContextChunk[];
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface LlmGenerateResponse {
  text: string;
  provider: string;
  model: string;
  promptId: string;
  promptVersion: string;
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  redactionCount: number;
}

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  complete(params: {
    systemPrompt: string;
    userPrompt: string;
    temperature: number;
    maxTokens: number;
    timeoutMs: number;
    promptId: string;
    contextChunks?: LlmContextChunk[];
    signal?: AbortSignal;
  }): Promise<{ text: string; promptTokens: number; completionTokens: number }>;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function normalizeForCompare(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function stripDuplicateTitle(title: string, content: string): string {
  const cleaned = content.replace(/\s+/g, ' ').trim();
  const trimmedTitle = title.trim();
  if (!trimmedTitle) return cleaned;

  const lowerCleaned = cleaned.toLowerCase();
  const lowerTitle = trimmedTitle.toLowerCase();
  if (lowerCleaned.startsWith(lowerTitle)) {
    return cleaned.slice(trimmedTitle.length).replace(/^[\s:.\-–—]+/, '').trim();
  }

  // Fallback for minor punctuation/whitespace normalization differences
  const normTitle = normalizeForCompare(trimmedTitle);
  const words = cleaned.split(' ');
  let prefixWords = 0;
  let built = '';
  for (let i = 0; i < words.length; i += 1) {
    built = built ? `${built} ${words[i]}` : (words[i] ?? '');
    if (normalizeForCompare(built) === normTitle) {
      prefixWords = i + 1;
      break;
    }
    if (normalizeForCompare(built).length > normTitle.length + 4) break;
  }
  if (prefixWords > 0) {
    return words.slice(prefixWords).join(' ').replace(/^[\s:.\-–—]+/, '').trim();
  }

  return cleaned;
}

interface ParsedRecord {
  sourceId: string;
  sourceType: string;
  title: string;
  description: string;
  status?: string;
  priority?: string;
  assignee?: string;
  project?: string;
  milestone?: string;
  owner?: string;
  team?: string;
  similarity: number;
}

function parseChunkRecord(chunk: LlmContextChunk): ParsedRecord {
  const body = stripDuplicateTitle(chunk.title, chunk.content);
  const fieldPatterns: Array<{ key: keyof Pick<ParsedRecord, 'status' | 'priority' | 'assignee' | 'project' | 'milestone' | 'owner' | 'team'>; label: string }> = [
    { key: 'status', label: 'Status' },
    { key: 'priority', label: 'Priority' },
    { key: 'assignee', label: 'Assignee' },
    { key: 'project', label: 'Project' },
    { key: 'milestone', label: 'Milestone' },
    { key: 'owner', label: 'Owner' },
    { key: 'team', label: 'Team' },
  ];

  const extracted: Partial<Record<(typeof fieldPatterns)[number]['key'], string>> = {};
  let description = body;

  const markerRegex = /\b(Status|Priority|Assignee|Project|Milestone|Owner|Team):\s*/gi;
  const matches = [...body.matchAll(markerRegex)];
  if (matches.length > 0 && matches[0]?.index !== undefined) {
    description = body.slice(0, matches[0].index).replace(/[\s.|]+$/, '').trim();
    for (let i = 0; i < matches.length; i += 1) {
      const m = matches[i]!;
      const label = (m[1] ?? '').toLowerCase();
      const start = (m.index ?? 0) + m[0].length;
      const end = i + 1 < matches.length ? (matches[i + 1]!.index ?? body.length) : body.length;
      const rawVal = body.slice(start, end).replace(/[\s.|]+$/, '').trim();
      const spec = fieldPatterns.find((p) => p.label.toLowerCase() === label);
      if (spec && rawVal) {
        extracted[spec.key] = rawVal;
      }
    }
  }

  return {
    sourceId: chunk.sourceId,
    sourceType: chunk.sourceType ?? 'record',
    title: chunk.title.trim(),
    description: description || chunk.title.trim(),
    similarity: chunk.similarity ?? 0,
    ...(extracted.status ? { status: extracted.status } : {}),
    ...(extracted.priority ? { priority: extracted.priority } : {}),
    ...(extracted.assignee ? { assignee: extracted.assignee } : {}),
    ...(extracted.project ? { project: extracted.project } : {}),
    ...(extracted.milestone ? { milestone: extracted.milestone } : {}),
    ...(extracted.owner ? { owner: extracted.owner } : {}),
    ...(extracted.team ? { team: extracted.team } : {}),
  };
}

function truncateAtWordBoundary(text: string, maxLen = 320): string {
  if (text.length <= maxLen) return text;
  const sliced = text.slice(0, maxLen);
  const lastSpace = sliced.lastIndexOf(' ');
  const cut = lastSpace > maxLen * 0.6 ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[,\s;]+$/, '')}...`;
}

function humanizeToken(val: string): string {
  return val.replace(/_/g, ' ');
}

function extractQuestion(userPrompt: string): string {
  const match = userPrompt.match(/Question:\s*(.+?)(?:\n\nAuthorized Context:|\nAuthorized Context:|$)/is);
  return (match?.[1] ?? userPrompt).trim();
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'from', 'as', 'and', 'or',
  'but', 'if', 'about', 'tell', 'me', 'us', 'my', 'our', 'your', 'can', 'you',
  'please', 'show', 'give', 'what', 'which', 'who', 'how', 'all', 'list', 'get',
  'do', 'does', 'did', 'have', 'has', 'had', 'this', 'that', 'these', 'those',
  'there', 'any', 'some', 'summary', 'summarize', 'overview', 'details', 'info',
  'information', 'explain', 'describe',
]);

function stemWord(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith('ies') && token.length > 4) return `${token.slice(0, -3)}y`;
  if (token.endsWith('ing') && token.length > 5) return token.slice(0, -3);
  if (token.endsWith('ed') && token.length > 4) return token.slice(0, -2);
  if (token.endsWith('es') && token.length > 4) return token.slice(0, -2);
  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 3) return token.slice(0, -1);
  return token;
}

function formatRecordBullet(rec: ParsedRecord, index?: number): string {
  const prefix = index !== undefined ? `${index}. ` : '- ';
  const metaParts: string[] = [];
  if (rec.status) metaParts.push(`Status: ${humanizeToken(rec.status)}`);
  if (rec.priority) metaParts.push(`Priority: ${rec.priority}`);
  if (rec.assignee) metaParts.push(`Assignee: ${rec.assignee}`);
  if (rec.owner) metaParts.push(`Owner: ${rec.owner}`);
  if (rec.project) metaParts.push(`Project: ${rec.project}`);
  if (rec.milestone) metaParts.push(`Milestone: ${rec.milestone}`);
  if (rec.team) metaParts.push(`Team: ${rec.team}`);

  const desc = truncateAtWordBoundary(rec.description, 320);
  const descWithPeriod = desc && !/[.!?]$/.test(desc) ? `${desc}.` : desc;
  const metaLine = metaParts.length > 0 ? `\n   ${metaParts.join(' | ')}` : '';
  return `${prefix}${rec.title} — ${descWithPeriod}${metaLine} [source:${rec.sourceId}]`;
}

function synthesizeGroundedAnswer(question: string, chunks: LlmContextChunk[]): string {
  const records = chunks.map(parseChunkRecord);
  const lowerQ = question.toLowerCase();

  // Optional status/priority filters inferred from the question
  const priorityFilters = ['urgent', 'high', 'medium', 'low'].filter((p) =>
    new RegExp(`\\b${p}\\b`, 'i').test(lowerQ),
  );
  const statusMap: Array<{ pattern: RegExp; value: string; label: string }> = [
    { pattern: /\bin[\s_-]?progress\b/i, value: 'in_progress', label: 'in progress' },
    { pattern: /\bin[\s_-]?review\b/i, value: 'in_review', label: 'in review' },
    { pattern: /\btodo|to[\s_-]?do|not started\b/i, value: 'todo', label: 'todo' },
    { pattern: /\bblocked\b/i, value: 'blocked', label: 'blocked' },
    { pattern: /\bdone|completed|finished\b/i, value: 'done', label: 'done' },
  ];
  const matchedStatus = statusMap.find((s) => s.pattern.test(lowerQ));

  let selected = records;
  const filterNotes: string[] = [];

  if (priorityFilters.length > 0) {
    const filtered = selected.filter(
      (r) => r.priority && priorityFilters.includes(r.priority.toLowerCase()),
    );
    if (filtered.length > 0) {
      selected = filtered;
      filterNotes.push(`${priorityFilters.join('/')} priority`);
    }
  }
  if (matchedStatus) {
    const filtered = selected.filter(
      (r) => r.status && r.status.toLowerCase().replace(/\s+/g, '_') === matchedStatus.value,
    );
    if (filtered.length > 0) {
      selected = filtered;
      filterNotes.push(`"${matchedStatus.label}" status`);
    }
  }

  const isOverview =
    /\b(tell me about|list|show|what are|all|overview|summary|summarize)\b/i.test(lowerQ) ||
    /^\s*(tasks?|projects?|milestones?|status)\s*\??\s*$/i.test(lowerQ);

  // If the question asks about specific terms, rank records by term/stem overlap
  const queryTerms = lowerQ
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w))
    .map(stemWord);

  if (!isOverview && queryTerms.length > 0) {
    const scored = selected.map((rec) => {
      const text = normalizeForCompare(
        `${rec.title} ${rec.description} ${rec.status ?? ''} ${rec.priority ?? ''} ${rec.assignee ?? ''} ${rec.project ?? ''} ${rec.milestone ?? ''}`,
      );
      const score = queryTerms.reduce((acc, term) => acc + (text.includes(term) ? 1 : 0), 0);
      return { rec, score };
    });
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.rec.similarity - a.rec.similarity;
    });
    const matched = scored.filter((s) => s.score > 0);
    selected = (matched.length > 0 ? matched : scored).map((s) => s.rec);
  }

  const displayRecords = selected.slice(0, isOverview ? 5 : 3);
  const allTasks = displayRecords.every((r) => r.sourceType === 'task');
  const allProjects = displayRecords.every((r) => r.sourceType === 'project');
  const allMilestones = displayRecords.every((r) => r.sourceType === 'milestone');
  const noun = allTasks
    ? displayRecords.length === 1 ? 'task' : 'tasks'
    : allProjects
      ? displayRecords.length === 1 ? 'project' : 'projects'
      : allMilestones
        ? displayRecords.length === 1 ? 'milestone' : 'milestones'
        : displayRecords.length === 1 ? 'record' : 'records';

  const filterSuffix = filterNotes.length > 0 ? ` with ${filterNotes.join(' and ')}` : '';

  if (isOverview) {
    const header = `Here ${displayRecords.length === 1 ? 'is' : 'are'} ${displayRecords.length} authorized ${noun}${filterSuffix} in your WorkSphere workspace:`;
    const body = displayRecords.map((rec, idx) => formatRecordBullet(rec, idx + 1)).join('\n\n');
    return `${header}\n\n${body}`;
  }

  const header =
    displayRecords.length === 1
      ? `Here is the most relevant authorized ${noun}${filterSuffix} for your question:`
      : `Based on your authorized WorkSphere ${noun}${filterSuffix}:`;
  const body = displayRecords.map((rec) => formatRecordBullet(rec)).join('\n\n');
  return `${header}\n\n${body}`;
}

/**
 * Deterministic offline LLM provider for tests, CI quality gates, and zero-key demos.
 */
export class DeterministicMockLlmProvider implements LlmProvider {
  public readonly name = 'mock';
  public readonly model = 'worksphere-mock-llm-v1';

  public async complete(params: {
    systemPrompt: string;
    userPrompt: string;
    temperature: number;
    maxTokens: number;
    timeoutMs: number;
    promptId: string;
    contextChunks?: LlmContextChunk[];
    signal?: AbortSignal;
  }): Promise<{ text: string; promptTokens: number; completionTokens: number }> {
    if (params.signal?.aborted) {
      throw new Error('Request aborted');
    }

    const promptTokens = estimateTokens(params.systemPrompt + params.userPrompt);

    if (params.promptId === 'task-triage') {
      const lower = params.userPrompt.toLowerCase();
      const suggestedPriority =
        lower.includes('outage') || lower.includes('security') || lower.includes('urgent')
          ? 'high'
          : lower.includes('blocked') || lower.includes('conflict')
            ? 'medium'
            : 'low';
      const category = lower.includes('security') || lower.includes('auth')
        ? 'security'
        : lower.includes('ui') || lower.includes('css')
          ? 'frontend'
          : 'engineering';
      const jsonText = JSON.stringify({
        category,
        suggestedPriority,
        summary: `Automated triage classification (${category}, ${suggestedPriority} priority) based solely on provided task text.`,
        confidence: 0.78,
        uncertainties: ['Advisory AI triage only; human owner should verify SLA impact.'],
      });
      return {
        text: jsonText,
        promptTokens,
        completionTokens: estimateTokens(jsonText),
      };
    }

    const chunks = params.contextChunks ?? [];
    if (chunks.length === 0) {
      const refusal =
        'Insufficient verified evidence in your authorized workspace records to answer this question.';
      return {
        text: refusal,
        promptTokens,
        completionTokens: estimateTokens(refusal),
      };
    }

    const question = extractQuestion(params.userPrompt);
    const answer = synthesizeGroundedAnswer(question, chunks);
    return {
      text: answer,
      promptTokens,
      completionTokens: estimateTokens(answer),
    };
  }
}

interface ChatCompletionPayload {
  choices?: Array<{ message?: { content?: string } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/**
 * OpenAI-compatible HTTP chat completions provider with bounded retry backoff.
 */
export class OpenAICompatibleLlmProvider implements LlmProvider {
  public readonly name: string;
  public readonly model: string;

  constructor(
    private readonly providerType: 'openai' | 'local',
    private readonly baseUrl: string,
    private readonly apiKey: string,
    model: string,
  ) {
    if (providerType === 'openai' && apiKey.trim().length === 0) {
      throw new Error('OPENAI_API_KEY is required when AI_PROVIDER=openai');
    }
    this.name = providerType;
    this.model = model;
  }

  public async complete(params: {
    systemPrompt: string;
    userPrompt: string;
    temperature: number;
    maxTokens: number;
    timeoutMs: number;
    promptId: string;
    signal?: AbortSignal;
  }): Promise<{ text: string; promptTokens: number; completionTokens: number }> {
    const endpoint = `${this.baseUrl.replace(/\/$/, '')}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey.trim().length > 0) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }

    let lastError: unknown;
    const maxAttempts = 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const timeoutSignal = AbortSignal.timeout(params.timeoutMs);
      const combinedSignal = params.signal
        ? AbortSignal.any([params.signal, timeoutSignal])
        : timeoutSignal;

      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: this.model,
            temperature: params.temperature,
            max_tokens: params.maxTokens,
            messages: [
              { role: 'system', content: params.systemPrompt },
              { role: 'user', content: params.userPrompt },
            ],
          }),
          signal: combinedSignal,
        });

        if (response.status === 429 || response.status >= 500) {
          throw new Error(`Transient HTTP ${response.status} from LLM provider`);
        }

        if (!response.ok) {
          throw new ServiceUnavailableError(`LLM provider rejected request with HTTP ${response.status}`);
        }

        const data = (await response.json()) as ChatCompletionPayload;
        const text = data.choices?.[0]?.message?.content?.trim();
        if (!text) {
          throw new ServiceUnavailableError('LLM provider returned empty completion');
        }

        return {
          text,
          promptTokens: data.usage?.prompt_tokens ?? estimateTokens(params.systemPrompt + params.userPrompt),
          completionTokens: data.usage?.completion_tokens ?? estimateTokens(text),
        };
      } catch (err) {
        lastError = err;
        if (params.signal?.aborted || err instanceof ServiceUnavailableError || attempt === maxAttempts) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 150 * Math.pow(2, attempt - 1)));
      }
    }

    throw new ServiceUnavailableError('LLM provider unavailable after retries', {
      reason: lastError instanceof Error ? lastError.message : 'unknown',
    });
  }
}

export class LlmGateway {
  private readonly promptLoader: PromptLoader;
  private readonly provider: LlmProvider;
  private readonly timeoutMs: number;
  private readonly defaultMaxTokens: number;
  private readonly aiEnabled: boolean;

  constructor(config: AppConfig, options?: { promptLoader?: PromptLoader; provider?: LlmProvider }) {
    this.promptLoader = options?.promptLoader ?? new PromptLoader();
    this.timeoutMs = config.AI_REQUEST_TIMEOUT_MS;
    this.defaultMaxTokens = config.AI_MAX_TOKENS;
    this.aiEnabled = config.AI_ENABLED;

    if (options?.provider) {
      this.provider = options.provider;
    } else if (config.AI_PROVIDER === 'mock') {
      this.provider = new DeterministicMockLlmProvider();
    } else {
      this.provider = new OpenAICompatibleLlmProvider(
        config.AI_PROVIDER,
        config.OPENAI_BASE_URL,
        config.OPENAI_API_KEY,
        config.AI_CHAT_MODEL,
      );
    }
  }

  public async generate(req: LlmGenerateRequest): Promise<LlmGenerateResponse> {
    if (!this.aiEnabled) {
      aiRequestsTotal.inc({ provider: this.provider.name, prompt_id: req.promptId, outcome: 'disabled' });
      throw new ServiceUnavailableError('AI assistant is disabled via AI_ENABLED=false');
    }

    const template = this.promptLoader.loadPrompt(req.promptId);
    const renderedUser = this.promptLoader.renderUserPrompt(template, req.variables);
    const { redactedText, redactionCount } = redactSensitiveData(renderedUser);
    const maxTokens = Math.min(req.maxTokens ?? template.modelDefaults.maxTokens, this.defaultMaxTokens);

    const start = performance.now();
    try {
      const result = await this.provider.complete({
        systemPrompt: template.systemPrompt,
        userPrompt: redactedText,
        temperature: template.modelDefaults.temperature,
        maxTokens,
        timeoutMs: this.timeoutMs,
        promptId: req.promptId,
        ...(req.contextChunks !== undefined ? { contextChunks: req.contextChunks } : {}),
        ...(req.signal !== undefined ? { signal: req.signal } : {}),
      });

      const latencyMs = Math.round(performance.now() - start);
      const estimatedCostUsd = Number(
        ((result.promptTokens * 0.00015 + result.completionTokens * 0.0006) / 1000).toFixed(6),
      );

      aiRequestsTotal.inc({ provider: this.provider.name, prompt_id: req.promptId, outcome: 'success' });
      aiTokensTotal.inc(
        { provider: this.provider.name, prompt_id: req.promptId, type: 'prompt' },
        result.promptTokens,
      );
      aiTokensTotal.inc(
        { provider: this.provider.name, prompt_id: req.promptId, type: 'completion' },
        result.completionTokens,
      );
      aiEstimatedCostUsdTotal.inc(
        { provider: this.provider.name, prompt_id: req.promptId },
        estimatedCostUsd,
      );
      aiLatencySeconds.observe(
        { provider: this.provider.name, prompt_id: req.promptId },
        latencyMs / 1000,
      );

      logInfo('ai_llm_completion', {
        orgId: req.orgId,
        provider: this.provider.name,
        model: this.provider.model,
        promptId: template.id,
        promptVersion: template.version,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        estimatedCostUsd,
        latencyMs,
        redactionCount,
      });

      return {
        text: result.text,
        provider: this.provider.name,
        model: this.provider.model,
        promptId: template.id,
        promptVersion: template.version,
        promptTokens: result.promptTokens,
        completionTokens: result.completionTokens,
        estimatedCostUsd,
        latencyMs,
        redactionCount,
      };
    } catch (error) {
      aiRequestsTotal.inc({ provider: this.provider.name, prompt_id: req.promptId, outcome: 'error' });
      logWarn('ai_llm_error', {
        orgId: req.orgId,
        provider: this.provider.name,
        promptId: req.promptId,
        error: error instanceof Error ? error.message : 'unknown',
      });
      throw error;
    }
  }
}
