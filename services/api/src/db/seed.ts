import bcrypt from 'bcryptjs';
import { fileURLToPath } from 'node:url';
import { createEmbeddingProvider } from '../ai/embeddings/index.js';
import { getConfig } from '../config/env.js';
import { AiVectorRepository } from '../repositories/aiVectorRepository.js';
import { AiIngestionService } from '../services/aiIngestionService.js';
import { closeDbPool, getDbPool, withTransaction } from './pool.js';

const DEMO_ORG_A_ID = '11111111-1111-4111-8111-111111111111';
const DEMO_ORG_B_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const PM_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const MEMBER_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const AUDITOR_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
const OWNER_B_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';

const TEAM_A_ID = '33333333-3333-4333-8333-333333333331';
const PROJECT_A_ID = '44444444-4444-4444-8444-444444444441';
const MILESTONE_A_ID = '55555555-5555-4555-8555-555555555551';
const TASK_A1_ID = '66666666-6666-4666-8666-666666666661';
const TASK_A2_ID = '66666666-6666-4666-8666-666666666662';
const PROJECT_B_ID = '77777777-7777-4777-8777-777777777771';
const TASK_B1_ID = '88888888-8888-4888-8888-888888888881';

function seedPasswordHash(raw: string): string {
  return bcrypt.hashSync(raw, 10);
}

export async function seedDatabase(options?: { keepPoolOpen?: boolean }): Promise<void> {
  const pool = getDbPool();
  const config = getConfig();

  try {
    await withTransaction(pool, async (client) => {
      await client.query(
        `INSERT INTO organisations (id, name, slug, plan)
         VALUES
           ($1, 'Acme Engineering', 'acme-eng', 'enterprise'),
           ($2, 'Northwind Labs', 'northwind-labs', 'pro')
         ON CONFLICT (id) DO NOTHING`,
        [DEMO_ORG_A_ID, DEMO_ORG_B_ID],
      );

      const pwHash = seedPasswordHash('WorkSphereSeed!2026');
      await client.query(
        `INSERT INTO users (id, email, password_hash, full_name, is_platform_admin)
         VALUES
           ($1, 'owner@acme.example', $6, 'Alice Owner', FALSE),
           ($2, 'pm@acme.example', $6, 'Bob Manager', FALSE),
           ($3, 'member@acme.example', $6, 'Charlie Member', FALSE),
           ($4, 'auditor@acme.example', $6, 'Dana Auditor', FALSE),
           ($5, 'owner@northwind.example', $6, 'Eve Northwind', FALSE)
         ON CONFLICT (id) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
        [OWNER_A_ID, PM_A_ID, MEMBER_A_ID, AUDITOR_A_ID, OWNER_B_ID, pwHash],
      );

      await client.query(
        `INSERT INTO memberships (org_id, user_id, role, status)
         VALUES
           ($1, $3, 'org_owner', 'active'),
           ($1, $4, 'project_manager', 'active'),
           ($1, $5, 'team_member', 'active'),
           ($1, $6, 'auditor', 'active'),
           ($2, $7, 'org_owner', 'active')
         ON CONFLICT (org_id, user_id) DO NOTHING`,
        [DEMO_ORG_A_ID, DEMO_ORG_B_ID, OWNER_A_ID, PM_A_ID, MEMBER_A_ID, AUDITOR_A_ID, OWNER_B_ID],
      );

      await client.query(
        `INSERT INTO teams (id, org_id, name, description, created_by_user_id)
         VALUES ($1, $2, 'Core Platform', 'Platform infrastructure and security team', $3)
         ON CONFLICT (id) DO NOTHING`,
        [TEAM_A_ID, DEMO_ORG_A_ID, OWNER_A_ID],
      );

      await client.query(
        `INSERT INTO team_members (org_id, team_id, user_id)
         VALUES ($1, $2, $3), ($1, $2, $4)
         ON CONFLICT (team_id, user_id) DO NOTHING`,
        [DEMO_ORG_A_ID, TEAM_A_ID, PM_A_ID, MEMBER_A_ID],
      );

      await client.query(
        `INSERT INTO projects (id, org_id, team_id, key, name, description, status, owner_id)
         VALUES
           ($1, $2, $3, 'PLAT', 'Multi-Tenant Auth Rollout', 'Hardening JWT rotation and RBAC boundaries', 'active', $4),
           ($5, $6, NULL, 'NWAI', 'Northwind Secret AI Roadmap', 'Confidential tenant B project', 'active', $7)
         ON CONFLICT (id) DO NOTHING`,
        [PROJECT_A_ID, DEMO_ORG_A_ID, TEAM_A_ID, PM_A_ID, PROJECT_B_ID, DEMO_ORG_B_ID, OWNER_B_ID],
      );

      await client.query(
        `INSERT INTO milestones (id, org_id, project_id, title, description, status)
         VALUES ($1, $2, $3, 'SOC2 Milestone 1', 'Complete token rotation and audit logging', 'in_progress')
         ON CONFLICT (id) DO NOTHING`,
        [MILESTONE_A_ID, DEMO_ORG_A_ID, PROJECT_A_ID],
      );

      await client.query(
        `INSERT INTO tasks (id, org_id, project_id, milestone_id, title, description, status, priority, assignee_id, reporter_id, version)
         VALUES
           ($1, $2, $3, $4, 'Enforce optimistic locking on task updates', 'Ensure concurrent edits return 409 Conflict with latest state.', 'in_progress', 'high', $5, $6, 1),
           ($7, $2, $3, $4, 'Quarterly executive compensation review', 'Restricted owner-only compliance briefing.', 'todo', 'medium', $8, $8, 1),
           ($9, $10, $11, NULL, 'Northwind private M&A integration', 'Confidential tenant B task never visible to Acme.', 'in_progress', 'urgent', $12, $12, 1)
         ON CONFLICT (id) DO NOTHING`,
        [
          TASK_A1_ID,
          DEMO_ORG_A_ID,
          PROJECT_A_ID,
          MILESTONE_A_ID,
          MEMBER_A_ID,
          PM_A_ID,
          TASK_A2_ID,
          OWNER_A_ID,
          TASK_B1_ID,
          DEMO_ORG_B_ID,
          PROJECT_B_ID,
          OWNER_B_ID,
        ],
      );

      await client.query(
        `INSERT INTO ai_action_proposals (
           org_id, requested_by_user_id, agent_thread_id, action_type,
           target_resource_type, target_resource_id, payload_json, previous_state_json, idempotency_key, status
         )
         VALUES (
           $1, $2, 'seed-thread-1', 'propose_task_reassignment',
           'task', $3,
           '{"expectedVersion": 1, "status": "in_review", "reason": "Optimistic locking implementation is ready for peer review."}'::jsonb,
           '{"status": "in_progress", "version": 1}'::jsonb,
           'seed:proposal:task-a1:v1',
           'pending'
         )
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [DEMO_ORG_A_ID, PM_A_ID, TASK_A1_ID],
      );
    });

    const embeddingProvider = createEmbeddingProvider(config);
    const repository = new AiVectorRepository(pool);
    const ingestion = new AiIngestionService(repository, embeddingProvider, {
      defaultRetentionDays: config.AI_DEFAULT_RETENTION_DAYS,
    });

    await ingestion.ingestDocument({
      orgId: DEMO_ORG_A_ID,
      sourceType: 'project',
      sourceId: PROJECT_A_ID,
      title: 'PLAT: Multi-Tenant Auth Rollout',
      content:
        'Hardening JWT rotation and RBAC boundaries. Status: active. Owner: Bob Manager. Team: Core Platform.',
      allowedRoles: ['org_owner', 'project_manager', 'team_member', 'auditor'],
    });

    await ingestion.ingestDocument({
      orgId: DEMO_ORG_A_ID,
      sourceType: 'milestone',
      sourceId: MILESTONE_A_ID,
      title: 'SOC2 Milestone 1',
      content:
        'Complete token rotation and audit logging. Status: in_progress. Project: PLAT: Multi-Tenant Auth Rollout.',
      allowedRoles: ['org_owner', 'project_manager', 'team_member', 'auditor'],
    });

    await ingestion.ingestDocument({
      orgId: DEMO_ORG_A_ID,
      sourceType: 'task',
      sourceId: TASK_A1_ID,
      title: 'Enforce optimistic locking on task updates',
      content:
        'Concurrent task updates must check version atomically in PostgreSQL and return HTTP 409 Conflict on mismatch with the latest server state. Status: in_progress. Priority: high. Assignee: Charlie Member. Project: PLAT: Multi-Tenant Auth Rollout. Milestone: SOC2 Milestone 1.',
      allowedRoles: ['org_owner', 'project_manager', 'team_member', 'auditor'],
    });

    await ingestion.ingestDocument({
      orgId: DEMO_ORG_A_ID,
      sourceType: 'task',
      sourceId: TASK_A2_ID,
      title: 'Quarterly executive compensation review',
      content:
        'Restricted executive compensation audit and SOC2 board signoff. Status: todo. Priority: medium. Assignee: Alice Owner. Project: PLAT: Multi-Tenant Auth Rollout. Milestone: SOC2 Milestone 1.',
      allowedRoles: ['org_owner', 'auditor'],
    });

    await ingestion.ingestDocument({
      orgId: DEMO_ORG_B_ID,
      sourceType: 'project',
      sourceId: PROJECT_B_ID,
      title: 'NWAI: Northwind Secret AI Roadmap',
      content: 'Confidential tenant B project. Status: active. Owner: Eve Northwind.',
      allowedRoles: ['org_owner'],
    });

    await ingestion.ingestDocument({
      orgId: DEMO_ORG_B_ID,
      sourceType: 'task',
      sourceId: TASK_B1_ID,
      title: 'Northwind private M&A integration',
      content:
        'Tenant B confidential acquisition roadmap and optimistic locking notes. Status: in_progress. Priority: urgent. Assignee: Eve Northwind. Project: NWAI: Northwind Secret AI Roadmap.',
      allowedRoles: ['org_owner'],
    });

    console.log(JSON.stringify({ event: 'db_seed_completed', orgs: 2, aiDocuments: 6 }));
  } finally {
    if (!options?.keepPoolOpen) {
      await closeDbPool();
    }
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase();

if (isEntrypoint) {
  seedDatabase().catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
}
