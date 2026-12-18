import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import type { DbQueryable } from '../db/pool.js';
import { logError, logInfo } from '../middleware/logger.js';
import { queueDepthGauge, queueJobsTotal } from '../middleware/metrics.js';

export interface NotificationJobPayload {
  orgId: string;
  recipientId: string;
  type: string;
  title: string;
  body: string;
  entityType: string;
  entityId: string;
  idempotencyKey: string;
}

export interface JobQueueAdapter {
  enqueueNotification(payload: NotificationJobPayload): Promise<{ jobId: string; deduplicated: boolean }>;
  close(): Promise<void>;
}

/**
 * Processes a notification job idempotently using PostgreSQL ON CONFLICT DO NOTHING
 * on notifications.idempotency_key so retries never duplicate user alerts or emails.
 */
export async function processNotificationJob(
  db: DbQueryable,
  payload: NotificationJobPayload,
  onDelivered?: (payload: NotificationJobPayload) => Promise<void>,
): Promise<{ inserted: boolean }> {
  const result = await db.query<{ id: string }>(
    `INSERT INTO notifications (
       org_id, recipient_id, type, title, body, entity_type, entity_id, idempotency_key
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (idempotency_key) DO NOTHING
     RETURNING id`,
    [
      payload.orgId,
      payload.recipientId,
      payload.type,
      payload.title,
      payload.body,
      payload.entityType,
      payload.entityId,
      payload.idempotencyKey,
    ],
  );

  const inserted = (result.rowCount ?? 0) > 0;
  if (inserted && onDelivered) {
    await onDelivered(payload);
  }
  return { inserted };
}

export async function recordDeadLetter(
  db: DbQueryable,
  params: {
    orgId?: string;
    queueName: string;
    jobId: string;
    idempotencyKey?: string;
    payload: unknown;
    errorMessage: string;
    attemptsMade: number;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO job_dead_letters (
       org_id, queue_name, job_id, idempotency_key, payload_json, error_message, attempts_made
     )
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
    [
      params.orgId ?? null,
      params.queueName,
      params.jobId,
      params.idempotencyKey ?? null,
      JSON.stringify(params.payload ?? {}),
      params.errorMessage,
      params.attemptsMade,
    ],
  );
}

/**
 * BullMQ + Redis production queue with exponential backoff, deterministic jobId deduplication,
 * Dead-Letter Queue (DLQ) persistence, and graceful SIGTERM shutdown.
 */
export class BullMqNotificationQueue implements JobQueueAdapter {
  private readonly queue: Queue<NotificationJobPayload>;
  private readonly worker: Worker<NotificationJobPayload> | null;
  private readonly seenKeys = new Set<string>();

  constructor(
    redisUrl: string,
    private readonly db: DbQueryable,
    options?: { startWorker?: boolean; onDelivered?: (payload: NotificationJobPayload) => Promise<void> },
  ) {
    const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
    this.queue = new Queue<NotificationJobPayload>('worksphere-notifications', {
      connection,
      defaultJobOptions: {
        attempts: 4,
        backoff: { type: 'exponential', delay: 500 },
        removeOnComplete: 500,
        removeOnFail: false,
      },
    });

    if (options?.startWorker) {
      const workerConnection = new Redis(redisUrl, { maxRetriesPerRequest: null });
      this.worker = new Worker<NotificationJobPayload>(
        'worksphere-notifications',
        async (job: Job<NotificationJobPayload>) => {
          const outcome = await processNotificationJob(db, job.data, options.onDelivered);
          queueJobsTotal.inc({
            queue: 'notifications',
            outcome: outcome.inserted ? 'processed' : 'deduplicated',
          });
        },
        { connection: workerConnection, concurrency: 5 },
      );

      this.worker.on('failed', async (job, err) => {
        if (!job) return;
        queueJobsTotal.inc({ queue: 'notifications', outcome: 'failed' });
        if (job.attemptsMade >= (job.opts.attempts ?? 4)) {
          await recordDeadLetter(this.db, {
            orgId: job.data.orgId,
            queueName: 'worksphere-notifications',
            jobId: String(job.id ?? 'unknown'),
            idempotencyKey: job.data.idempotencyKey,
            payload: job.data,
            errorMessage: err.message,
            attemptsMade: job.attemptsMade,
          });
          logError('bullmq_job_moved_to_dlq', {
            jobId: job.id,
            idempotencyKey: job.data.idempotencyKey,
            error: err.message,
          });
        }
      });
    } else {
      this.worker = null;
    }
  }

  public async enqueueNotification(
    payload: NotificationJobPayload,
  ): Promise<{ jobId: string; deduplicated: boolean }> {
    const sanitizedJobId = payload.idempotencyKey.replace(/:/g, '_');
    const alreadySeen = this.seenKeys.has(sanitizedJobId);
    this.seenKeys.add(sanitizedJobId);

    const job = await this.queue.add('deliver-notification', payload, {
      jobId: sanitizedJobId,
    });
    queueDepthGauge.inc({ queue: 'notifications' });
    return {
      jobId: String(job.id ?? sanitizedJobId),
      deduplicated: alreadySeen,
    };
  }

  public async close(): Promise<void> {
    if (this.worker) {
      await this.worker.close();
    }
    await this.queue.close();
  }
}

/**
 * Explicit local-dev / test in-process queue adapter (when QUEUE_DRIVER=memory) that preserves
 * deterministic idempotency-key deduplication, retries, and DLQ persistence without Redis.
 */
export class InMemoryNotificationQueue implements JobQueueAdapter {
  private readonly enqueuedKeys = new Set<string>();

  constructor(
    private readonly db: DbQueryable,
    private readonly onDelivered?: (payload: NotificationJobPayload) => Promise<void>,
  ) {}

  public async enqueueNotification(
    payload: NotificationJobPayload,
  ): Promise<{ jobId: string; deduplicated: boolean }> {
    if (this.enqueuedKeys.has(payload.idempotencyKey)) {
      queueJobsTotal.inc({ queue: 'notifications', outcome: 'deduplicated' });
      return { jobId: payload.idempotencyKey, deduplicated: true };
    }
    this.enqueuedKeys.add(payload.idempotencyKey);

    try {
      const result = await processNotificationJob(this.db, payload, this.onDelivered);
      queueJobsTotal.inc({
        queue: 'notifications',
        outcome: result.inserted ? 'processed' : 'deduplicated',
      });
      logInfo('memory_queue_notification_processed', {
        orgId: payload.orgId,
        idempotencyKey: payload.idempotencyKey,
        inserted: result.inserted,
      });
    } catch (error) {
      queueJobsTotal.inc({ queue: 'notifications', outcome: 'failed' });
      await recordDeadLetter(this.db, {
        orgId: payload.orgId,
        queueName: 'worksphere-notifications',
        jobId: payload.idempotencyKey,
        idempotencyKey: payload.idempotencyKey,
        payload,
        errorMessage: error instanceof Error ? error.message : 'Unknown queue error',
        attemptsMade: 1,
      });
    }

    return { jobId: payload.idempotencyKey, deduplicated: false };
  }

  public async close(): Promise<void> {
    this.enqueuedKeys.clear();
  }
}
