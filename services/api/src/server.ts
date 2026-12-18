import { createApp } from './app.js';
import { getConfig } from './config/env.js';
import { closeDbPool, getDbPool } from './db/pool.js';
import { logInfo } from './middleware/logger.js';

async function start(): Promise<void> {
  const config = getConfig();
  const pool = getDbPool();
  const runtime = createApp({ pool, config });

  const server = runtime.app.listen(config.PORT, () => {
    logInfo('api_server_started', {
      port: config.PORT,
      queueDriver: config.QUEUE_DRIVER,
      aiEnabled: config.AI_ENABLED,
      aiProvider: config.AI_PROVIDER,
    });
  });

  const shutdown = async (signal: string) => {
    logInfo('api_server_shutting_down', { signal });
    server.close(async () => {
      await runtime.close();
      await closeDbPool();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

start().catch((err) => {
  console.error('Failed to start WorkSphere API server:', err);
  process.exit(1);
});
