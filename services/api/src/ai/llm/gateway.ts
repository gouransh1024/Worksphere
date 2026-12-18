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

export interface LlmGenerateRequest {
  orgId: string;
  promptId: string;
  variables: Record<string, string>;
  contextChunks?: Array<{ sourceId: string; title: string; content: string }>;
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
    contextChunks?: Array<{ sourceId: string; title: string; content: string }>;
    signal?: AbortSignal;
  }): Promise<{ text: string; promptTokens: number; completionTokens: number }>;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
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
    contextChunks?: Array<{ sourceId: string; title: string; content: string }>;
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

    const lines = chunks.slice(0, 3).map(
      (chunk) => `- ${chunk.title}: ${chunk.content.slice(0, 180)} [source:${chunk.sourceId}]`,
    );
    const answer = `Based on authorized WorkSphere records:\n${lines.join('\n')}`;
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
