import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export const metricsRegistry = new Registry();
collectDefaultMetrics({ register: metricsRegistry, prefix: 'worksphere_api_' });

export const httpRequestsTotal = new Counter({
  name: 'worksphere_http_requests_total',
  help: 'Total HTTP requests processed by WorkSphere API',
  labelNames: ['method', 'route', 'status'] as const,
  registers: [metricsRegistry],
});

export const httpRequestDurationSeconds = new Histogram({
  name: 'worksphere_http_request_duration_seconds',
  help: 'HTTP request latency in seconds',
  labelNames: ['method', 'route'] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [metricsRegistry],
});

export const aiRequestsTotal = new Counter({
  name: 'worksphere_ai_requests_total',
  help: 'Total AI requests by provider, prompt, and outcome',
  labelNames: ['provider', 'prompt_id', 'outcome'] as const,
  registers: [metricsRegistry],
});

export const aiTokensTotal = new Counter({
  name: 'worksphere_ai_tokens_total',
  help: 'Total AI tokens consumed by prompt and type',
  labelNames: ['provider', 'prompt_id', 'type'] as const,
  registers: [metricsRegistry],
});

export const aiEstimatedCostUsdTotal = new Counter({
  name: 'worksphere_ai_estimated_cost_usd_total',
  help: 'Estimated AI cost in USD',
  labelNames: ['provider', 'prompt_id'] as const,
  registers: [metricsRegistry],
});

export const aiLatencySeconds = new Histogram({
  name: 'worksphere_ai_latency_seconds',
  help: 'AI generation latency in seconds',
  labelNames: ['provider', 'prompt_id'] as const,
  buckets: [0.02, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [metricsRegistry],
});

export const queueJobsTotal = new Counter({
  name: 'worksphere_queue_jobs_total',
  help: 'Background queue jobs processed',
  labelNames: ['queue', 'outcome'] as const,
  registers: [metricsRegistry],
});

export const queueDepthGauge = new Gauge({
  name: 'worksphere_queue_depth',
  help: 'Current queued job count',
  labelNames: ['queue'] as const,
  registers: [metricsRegistry],
});
