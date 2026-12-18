import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { createPgConfig } from '@electric-sql/pglite/node-postgres';
import { vector } from '@electric-sql/pglite-pgvector';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { Pool } from 'pg';
import { runMigrations } from './migrate.js';

export interface LocalPostgresHandle {
  port: number;
  connectionString: string;
  createPool: () => Pool;
  stop: () => Promise<void>;
}

async function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate ephemeral TCP port')));
        return;
      }
      const allocated = addr.port;
      srv.close((err) => {
        if (err) reject(err);
        else resolvePort(allocated);
      });
    });
  });
}

/**
 * Starts an embedded PostgreSQL 16 + pgvector TCP socket server powered by PGlite
 * for environments where Docker or native PostgreSQL is not installed.
 */
export async function startLocalPostgresServer(options?: {
  port?: number;
  dataDir?: string;
  skipMigrations?: boolean;
}): Promise<LocalPostgresHandle> {
  const dataDir = options?.dataDir;
  if (dataDir) {
    mkdirSync(resolve(dataDir), { recursive: true });
  }

  const db = dataDir
    ? new PGlite(dataDir, { extensions: { vector } })
    : new PGlite({ extensions: { vector } });
  await db.waitReady;

  const actualPort =
    options?.port === undefined || options.port === 0 ? await findFreePort() : options.port;

  const socketServer = new PGLiteSocketServer({
    db,
    host: '127.0.0.1',
    port: actualPort,
  });
  await socketServer.start();

  const connectionString = `postgresql://worksphere:worksphere@127.0.0.1:${actualPort}/postgres`;

  const createPool = () => new Pool(createPgConfig(db) as unknown as ConstructorParameters<typeof Pool>[0]);

  if (!options?.skipMigrations) {
    const pool = createPool();
    try {
      await runMigrations(pool);
    } finally {
      await pool.end();
    }
  }

  return {
    port: actualPort,
    connectionString,
    createPool,
    stop: async () => {
      await socketServer.stop();
      await db.close();
    },
  };
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase();

if (isEntrypoint) {
  const port = Number(process.env.PGPORT ?? 5432);
  const dataDir = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../../.local-pgdata',
  );
  startLocalPostgresServer({ port, dataDir })
    .then((handle) => {
      console.log(
        JSON.stringify({
          event: 'local_postgres_ready',
          port: handle.port,
          connectionString: handle.connectionString,
          dataDir,
        }),
      );
      const shutdown = async () => {
        await handle.stop();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('Failed to start local PostgreSQL server:', err);
      process.exit(1);
    });
}
