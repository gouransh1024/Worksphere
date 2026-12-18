import { getConfig } from './config/env.js';
import { closeDbPool, getDbPool } from './db/pool.js';
import { BullMqNotificationQueue } from './infra/queue.js';
import { logInfo } from './middleware/logger.js';

async function startWorker(): Promise<void> {
  const config = getConfig();
  const pool = getDbPool();

  if (config.QUEUE_DRIVER !== 'bullmq') {
    logInfo('worker_skipped_memory_mode', { queueDriver: config.QUEUE_DRIVER });
    return;
  }

  const queue = new BullMqNotificationQueue(config.REDIS_URL, pool, { startWorker: true });
  logInfo('bullmq_worker_started', { queue: 'worksphere-notifications' });

  const shutdown = async (signal: string) => {
    logInfo('bullmq_worker_shutting_down', { signal });
    await queue.close();
    await closeDbPool();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

startWorker().catch((err) => {
  console.error('Failed to start WorkSphere worker:', err);
  process.exit(1);
});
