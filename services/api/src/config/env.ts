import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: z.string().default('http://localhost:3000,http://127.0.0.1:3000'),
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgresql://worksphere:worksphere_dev_password@127.0.0.1:5432/worksphere'),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(20),
  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
  QUEUE_DRIVER: z.enum(['bullmq', 'memory']).default('bullmq'),
  JWT_ACCESS_SECRET: z
    .string()
    .min(16)
    .default('dev-access-secret-change-in-production-32bytes'),
  JWT_REFRESH_SECRET: z
    .string()
    .min(16)
    .default('dev-refresh-secret-change-in-production-32bytes'),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  AI_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  AI_PROVIDER: z.enum(['mock', 'openai', 'local']).default('mock'),
  AI_EMBEDDING_MODEL: z.string().min(1).default('text-embedding-3-small'),
  AI_EMBEDDING_DIMENSIONS: z.coerce.number().int().min(64).max(3072).default(384),
  AI_EMBEDDING_VERSION: z.string().min(1).default('mock-v1-384'),
  AI_CHAT_MODEL: z.string().min(1).default('gpt-4o-mini'),
  OPENAI_API_KEY: z.string().optional().default(''),
  OPENAI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(10000),
  AI_MAX_INPUT_CHARS: z.coerce.number().int().min(100).max(50000).default(8000),
  AI_MAX_TOKENS: z.coerce.number().int().min(64).max(8192).default(1024),
  AI_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).max(1000).default(30),
  AI_DEFAULT_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(365),
  PYTHON_AI_URL: z
    .string()
    .min(1)
    .default('http://127.0.0.1:8000')
    .transform((v) => (/^https?:\/\//i.test(v) ? v : `http://${v}`))
    .pipe(z.string().url()),
  INTERNAL_SERVICE_TOKEN: z.string().min(8).default('dev-internal-service-token'),
  EMAIL_PROVIDER: z.enum(['sandbox', 'smtp']).default('sandbox'),
  STORAGE_PROVIDER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_DIR: z.string().default('./.local-storage'),
  WEBHOOK_HMAC_SECRET: z.string().default('dev-webhook-hmac-secret'),
});

export type AppConfig = z.infer<typeof envSchema>;

let cachedConfig: AppConfig | null = null;

/**
 * Parses and validates environment variables once per process unless overridden.
 */
export function loadConfig(envSource: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(envSource);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}

export function getConfig(): AppConfig {
  if (!cachedConfig) {
    cachedConfig = loadConfig();
  }
  return cachedConfig;
}
