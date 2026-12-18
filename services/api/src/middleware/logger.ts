const REDACTED_KEYS = new Set([
  'password',
  'passwordHash',
  'token',
  'refreshToken',
  'accessToken',
  'authorization',
  'apiKey',
  'secret',
  'prompt',
  'rawPrompt',
]);

function sanitizeMeta(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (REDACTED_KEYS.has(key)) {
      out[key] = '[REDACTED]';
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = sanitizeMeta(value as Record<string, unknown>);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function logInfo(event: string, meta: Record<string, unknown> = {}): void {
  if (process.env.NODE_ENV === 'test') return;
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      level: 'info',
      service: 'worksphere-api',
      event,
      ...sanitizeMeta(meta),
    }),
  );
}

export function logWarn(event: string, meta: Record<string, unknown> = {}): void {
  if (process.env.NODE_ENV === 'test') return;
  console.warn(
    JSON.stringify({
      ts: new Date().toISOString(),
      level: 'warn',
      service: 'worksphere-api',
      event,
      ...sanitizeMeta(meta),
    }),
  );
}

export function logError(event: string, meta: Record<string, unknown> = {}): void {
  console.error(
    JSON.stringify({
      ts: new Date().toISOString(),
      level: 'error',
      service: 'worksphere-api',
      event,
      ...sanitizeMeta(meta),
    }),
  );
}
