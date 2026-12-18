import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { closeDbPool, getDbPool } from './pool.js';

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

/**
 * Applies pending SQL migrations in deterministic filename order and verifies checksums
 * for previously applied migrations.
 */
export async function runMigrations(
  pool: Pool,
  migrationsDir: string = MIGRATIONS_DIR,
): Promise<MigrationResult> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename    VARCHAR(255) PRIMARY KEY,
      checksum    VARCHAR(64)  NOT NULL,
      applied_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
    );
  `);

  const entries = (await readdir(migrationsDir))
    .filter((name) => name.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  const existingResult = await pool.query<{ filename: string; checksum: string }>(
    'SELECT filename, checksum FROM schema_migrations',
  );
  const existingMap = new Map(existingResult.rows.map((row) => [row.filename, row.checksum]));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const filename of entries) {
    const sql = await readFile(join(migrationsDir, filename), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');

    const previousChecksum = existingMap.get(filename);
    if (previousChecksum !== undefined) {
      if (previousChecksum !== checksum) {
        throw new Error(
          `Migration checksum mismatch for ${filename}. Never edit an already-applied migration.`,
        );
      }
      skipped.push(filename);
      continue;
    }

    const client = await pool.connect();
    try {
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)',
        [filename, checksum],
      );
      applied.push(filename);
    } finally {
      client.release();
    }
  }

  return { applied, skipped };
}

async function main(): Promise<void> {
  const pool = getDbPool();
  try {
    const result = await runMigrations(pool);
    console.log(
      JSON.stringify({
        event: 'db_migrations_completed',
        applied: result.applied,
        skipped: result.skipped,
      }),
    );
  } finally {
    await closeDbPool();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase();

if (isEntrypoint) {
  main().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
