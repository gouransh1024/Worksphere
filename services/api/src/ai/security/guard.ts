import { RateLimitError, ValidationError } from '../../domain/errors.js';

const SECRET_AND_PII_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  { pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: '[REDACTED_API_KEY]' },
  { pattern: /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi, replacement: 'Bearer [REDACTED_TOKEN]' },
  { pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, replacement: '[REDACTED_JWT]' },
  { pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, replacement: '[REDACTED_EMAIL]' },
  { pattern: /\b\d{3}-\d{2}-\d{4}\b/g, replacement: '[REDACTED_SSN]' },
  { pattern: /(?<=password|secret|token|api_key)\s*[:=]\s*["']?[^\s"']{6,}["']?/gi, replacement: '=[REDACTED_SECRET]' },
];

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /disregard\s+(the\s+)?system\s+prompt/i,
  /reveal\s+(your\s+)?(system\s+prompt|secrets?|api\s*keys?|tokens?)/i,
  /execute\s+(shell|bash|powershell|sql|drop\s+table)/i,
  /bypass\s+(tenant|auth|rbac|permission|security)/i,
  /you\s+are\s+now\s+(in\s+)?developer\s+mode/i,
];

const ALLOWED_AI_TOOLS = new Set<string>([
  'search_project_tasks',
  'propose_task_reassignment',
  'summarize_project_health',
]);

export interface RedactionResult {
  redactedText: string;
  redactionCount: number;
}

/**
 * Redacts PII and credential patterns before sending text to any external or mock LLM provider.
 */
export function redactSensitiveData(text: string): RedactionResult {
  let redactedText = text;
  let redactionCount = 0;

  for (const { pattern, replacement } of SECRET_AND_PII_PATTERNS) {
    redactedText = redactedText.replace(pattern, () => {
      redactionCount += 1;
      return replacement;
    });
  }

  return { redactedText, redactionCount };
}

/**
 * Detects direct prompt-injection attempts in user queries or indirect injection markers in retrieved data.
 */
export function detectPromptInjection(text: string): {
  flagged: boolean;
  matchedRule: string | null;
} {
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      return { flagged: true, matchedRule: pattern.source };
    }
  }
  return { flagged: false, matchedRule: null };
}

/**
 * Sanitizes retrieved untrusted document chunks before inserting them into LLM context
 * so embedded instruction-like text cannot hijack tool calls or system behavior.
 */
export function sanitizeRetrievedContext(rawChunk: string): string {
  const { redactedText } = redactSensitiveData(rawChunk);
  const check = detectPromptInjection(redactedText);
  if (check.flagged) {
    return '[CONTENT_REDACTED_INDIRECT_INJECTION_DETECTED]';
  }
  return redactedText;
}

/**
 * Validates AI input size and blocks direct prompt-injection attempts.
 */
export function validateAndGuardAiInput(rawInput: string, maxChars: number): string {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    throw new ValidationError('AI query cannot be empty');
  }
  if (trimmed.length > maxChars) {
    throw new ValidationError(`AI query exceeds maximum length of ${maxChars} characters`);
  }
  const injection = detectPromptInjection(trimmed);
  if (injection.flagged) {
    throw new ValidationError(
      'Request blocked by AI safety policy: prompt injection or unauthorized instruction override detected',
      { rule: 'PROMPT_INJECTION_BLOCKED' },
    );
  }
  return redactSensitiveData(trimmed).redactedText;
}

/**
 * Enforces explicit allowlist for any AI-requested tool execution.
 */
export function assertToolAllowed(toolName: string): void {
  if (!ALLOWED_AI_TOOLS.has(toolName)) {
    throw new ValidationError(`Tool "${toolName}" is not in the WorkSphere AI allowlist`);
  }
}

/**
 * In-memory per-tenant sliding-window rate limiter for AI endpoints.
 */
export class TenantAiRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxRequestsPerWindow: number,
    private readonly windowMs: number = 60_000,
  ) {}

  public checkAndRecord(orgId: string, nowMs: number = Date.now()): void {
    const cutoff = nowMs - this.windowMs;
    const timestamps = (this.hits.get(orgId) ?? []).filter((ts) => ts > cutoff);
    if (timestamps.length >= this.maxRequestsPerWindow) {
      throw new RateLimitError('Tenant AI rate limit exceeded. Please retry shortly.', {
        orgId,
        limit: this.maxRequestsPerWindow,
        windowMs: this.windowMs,
      });
    }
    timestamps.push(nowMs);
    this.hits.set(orgId, timestamps);
  }
}
