import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeterministicMockEmbeddingProvider } from '../../src/ai/embeddings/provider.js';
import { type LocalPostgresHandle, startLocalPostgresServer } from '../../src/db/localPgServer.js';
import { runMigrations } from '../../src/db/migrate.js';
import { AiVectorRepository } from '../../src/repositories/aiVectorRepository.js';
import { AiIngestionService } from '../../src/services/aiIngestionService.js';
import { AiRetrievalService } from '../../src/services/aiRetrievalService.js';

describe('PostgreSQL + pgvector Schema & Security Integration', () => {
  let pgHandle: LocalPostgresHandle | null = null;
  let pool: Pool;
  const orgA = randomUUID();
  const orgB = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  const projectA = randomUUID();
  const projectB = randomUUID();
  const taskPublicA = randomUUID();
  const taskOwnerOnlyA = randomUUID();
  const taskDeletedA = randomUUID();
  const taskExpiredA = randomUUID();
  const taskOrgB = randomUUID();

  beforeAll(async () => {
    if (process.env.TEST_EXTERNAL_DB === 'true' && process.env.DATABASE_URL) {
      pool = new Pool({ connectionString: process.env.DATABASE_URL });
    } else {
      pgHandle = await startLocalPostgresServer({ port: 0, skipMigrations: true });
      pool = pgHandle.createPool();
    }
    await runMigrations(pool);
    // Run a second time to verify migration idempotency
    const secondRun = await runMigrations(pool);
    expect(secondRun.applied).toEqual([]);

    await pool.query(
      `INSERT INTO organisations (id, name, slug, plan)
       VALUES ($1, 'Integration Org A', $3, 'enterprise'),
              ($2, 'Integration Org B', $4, 'pro')`,
      [orgA, orgB, `org-a-${orgA.slice(0, 8)}`, `org-b-${orgB.slice(0, 8)}`],
    );

    await pool.query(
      `INSERT INTO users (id, email, password_hash, full_name)
       VALUES ($1, $3, 'hash', 'User A'),
              ($2, $4, 'hash', 'User B')`,
      [userA, userB, `a-${userA.slice(0, 8)}@example.com`, `b-${userB.slice(0, 8)}@example.com`],
    );

    await pool.query(
      `INSERT INTO memberships (org_id, user_id, role)
       VALUES ($1, $3, 'org_owner'), ($2, $4, 'org_owner')`,
      [orgA, orgB, userA, userB],
    );

    await pool.query(
      `INSERT INTO projects (id, org_id, key, name, owner_id)
       VALUES ($1, $2, 'PA', 'Project A', $3),
              ($4, $5, 'PB', 'Project B', $6)`,
      [projectA, orgA, userA, projectB, orgB, userB],
    );
  });

  afterAll(async () => {
    if (pool) {
      await pool.end();
    }
    if (pgHandle) {
      await pgHandle.stop();
    }
  });

  it('rejects cross-tenant task -> project foreign key at DB level', async () => {
    const queryPool = pgHandle ? pgHandle.createPool() : pool;
    try {
      await expect(
        queryPool.query(
          `INSERT INTO tasks (id, org_id, project_id, title, reporter_id)
           VALUES ($1, $2, $3, 'Cross-tenant leak attempt', $4)`,
          [randomUUID(), orgA, projectB, userA],
        ),
      ).rejects.toThrow();
    } finally {
      if (pgHandle) await queryPool.end();
    }
  });

  it('enforces audit_logs immutability via PostgreSQL trigger', async () => {
    const auditId = randomUUID();
    await pool.query(
      `INSERT INTO audit_logs (id, org_id, actor_id, actor_role, action, resource_type, request_id)
       VALUES ($1, $2, $3, 'org_owner', 'project.created', 'project', 'req-test-1')`,
      [auditId, orgA, userA],
    );

    const p1 = pgHandle ? pgHandle.createPool() : pool;
    try {
      await expect(
        p1.query('UPDATE audit_logs SET action = $1 WHERE id = $2', ['tampered', auditId]),
      ).rejects.toThrow(/immutable/i);
    } finally {
      if (pgHandle) await p1.end();
    }

    const p2 = pgHandle ? pgHandle.createPool() : pool;
    try {
      await expect(p2.query('DELETE FROM audit_logs WHERE id = $1', [auditId])).rejects.toThrow(
        /immutable/i,
      );
    } finally {
      if (pgHandle) await p2.end();
    }
  });

  it('blocks cross-tenant, unauthorized-role, deleted, and retention-expired chunks in pgvector search', async () => {
    const repo = new AiVectorRepository(pool);
    const embeddings = new DeterministicMockEmbeddingProvider({ dimensions: 384 });
    const ingestion = new AiIngestionService(repo, embeddings);
    const retrieval = new AiRetrievalService(repo, embeddings, true);

    await ingestion.ingestDocument({
      orgId: orgA,
      sourceType: 'task',
      sourceId: taskPublicA,
      title: 'SOC2 Security Audit Checklist',
      content: 'Rotate API keys and verify tenant isolation in WorkSphere.',
      allowedRoles: ['org_owner', 'project_manager', 'team_member', 'auditor'],
    });

    await ingestion.ingestDocument({
      orgId: orgA,
      sourceType: 'task',
      sourceId: taskOwnerOnlyA,
      title: 'Executive Compensation SOC2 Audit',
      content: 'Confidential owner-only executive salary review and security audit.',
      allowedRoles: ['org_owner'],
    });

    await ingestion.ingestDocument({
      orgId: orgA,
      sourceType: 'task',
      sourceId: taskDeletedA,
      title: 'Deleted SOC2 Security Draft',
      content: 'This security audit draft was deleted and must never appear.',
      allowedRoles: ['org_owner', 'team_member'],
    });
    await ingestion.removeDocument(orgA, 'task', taskDeletedA);

    await ingestion.ingestDocument({
      orgId: orgA,
      sourceType: 'task',
      sourceId: taskExpiredA,
      title: 'Expired SOC2 Retention Record',
      content: 'This security audit record expired yesterday.',
      allowedRoles: ['org_owner', 'team_member'],
      retentionUntil: new Date(Date.now() - 60_000),
    });

    await ingestion.ingestDocument({
      orgId: orgB,
      sourceType: 'task',
      sourceId: taskOrgB,
      title: 'Org B Confidential Security Audit',
      content: 'Northwind tenant B security audit details.',
      allowedRoles: ['org_owner', 'team_member'],
    });

    const memberSearch = await retrieval.search({
      orgId: orgA,
      userRole: 'team_member',
      query: 'SOC2 security audit',
      limit: 10,
    });

    expect(memberSearch.enabled).toBe(true);
    expect(memberSearch.hits.map((h) => h.sourceId)).toEqual([taskPublicA]);

    const ownerSearch = await retrieval.search({
      orgId: orgA,
      userRole: 'org_owner',
      query: 'SOC2 security audit',
      limit: 10,
    });

    const ownerSourceIds = ownerSearch.hits.map((h) => h.sourceId);
    expect(ownerSourceIds).toContain(taskPublicA);
    expect(ownerSourceIds).toContain(taskOwnerOnlyA);
    expect(ownerSourceIds).not.toContain(taskDeletedA);
    expect(ownerSourceIds).not.toContain(taskExpiredA);
    expect(ownerSourceIds).not.toContain(taskOrgB);
  });
});
