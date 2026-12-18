import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { loadConfig } from './config/env.js';
import { startLocalPostgresServer } from './db/localPgServer.js';
import { seedDatabase } from './db/seed.js';
import { logInfo } from './middleware/logger.js';

async function startLocalStack(): Promise<void> {
  const dataDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../.local-pgdata');
  const pgPort = Number(process.env.PGPORT ?? 5432);
  const pgHandle = await startLocalPostgresServer({ port: pgPort, dataDir });

  // Point getDbPool() / seedDatabase() at the embedded PGlite TCP server
  process.env.DATABASE_URL = pgHandle.connectionString;
  process.env.QUEUE_DRIVER = process.env.QUEUE_DRIVER ?? 'memory';
  process.env.AI_ENABLED = process.env.AI_ENABLED ?? 'true';
  process.env.AI_PROVIDER = process.env.AI_PROVIDER ?? 'mock';

  await seedDatabase({ keepPoolOpen: true });

  const pool = pgHandle.createPool();
  const config = loadConfig(process.env);
  const runtime = createApp({ pool, config });

  const server = runtime.app.listen(config.PORT, () => {
    logInfo('worksphere_local_api_ready', {
      apiUrl: `http://localhost:${config.PORT}`,
      docsUrl: `http://localhost:${config.PORT}/api/docs`,
      postgresPort: pgHandle.port,
      queueDriver: config.QUEUE_DRIVER,
      aiProvider: config.AI_PROVIDER,
    });
  });

  const shutdown = async () => {
    server.close(async () => {
      await runtime.close();
      await pool.end();
      await pgHandle.stop();
      process.exit(0);
    });
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

startLocalStack().catch((err) => {
  console.error('Failed to start local WorkSphere API + Postgres:', err);
  process.exit(1);
});
