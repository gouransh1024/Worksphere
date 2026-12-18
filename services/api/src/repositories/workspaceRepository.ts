import type { Pool } from 'pg';
import type { DbQueryable } from '../db/pool.js';
import type { UserRole } from '../domain/roles.js';

export class WorkspaceRepository {
  constructor(private readonly pool: Pool) {}

  public async getOrganisation(orgId: string) {
    const res = await this.pool.query(
      `SELECT id, name, slug, plan, settings, created_at, updated_at
       FROM organisations
       WHERE id = $1 AND deleted_at IS NULL`,
      [orgId],
    );
    return res.rows[0] ?? null;
  }

  public async updateOrganisationPlan(orgId: string, plan: string, subscriptionId: string) {
    const res = await this.pool.query(
      `UPDATE organisations
       SET plan = $2,
           settings = settings || jsonb_build_object('billingSubscriptionId', $3::text),
           updated_at = NOW()
       WHERE id = $1 AND deleted_at IS NULL
       RETURNING id, name, slug, plan, settings, updated_at`,
      [orgId, plan, subscriptionId],
    );
    return res.rows[0] ?? null;
  }

  public async listOrgMembers(orgId: string) {
    const res = await this.pool.query(
      `SELECT m.user_id, m.role, m.status, u.email, u.full_name, m.created_at
       FROM memberships m
       INNER JOIN users u ON u.id = m.user_id
       WHERE m.org_id = $1
       ORDER BY m.created_at ASC`,
      [orgId],
    );
    return res.rows;
  }

  public async listTeams(orgId: string) {
    const res = await this.pool.query(
      `SELECT t.id, t.org_id, t.name, t.description, t.created_by_user_id, t.created_at,
              COUNT(tm.user_id)::int AS member_count
       FROM teams t
       LEFT JOIN team_members tm ON tm.org_id = t.org_id AND tm.team_id = t.id
       WHERE t.org_id = $1
       GROUP BY t.id
       ORDER BY t.name ASC`,
      [orgId],
    );
    return res.rows;
  }

  public async createTeam(params: {
    orgId: string;
    name: string;
    description: string;
    createdByUserId: string;
  }) {
    const res = await this.pool.query(
      `INSERT INTO teams (org_id, name, description, created_by_user_id)
       VALUES ($1, $2, $3, $4)
       RETURNING id, org_id, name, description, created_by_user_id, created_at`,
      [params.orgId, params.name, params.description, params.createdByUserId],
    );
    return res.rows[0]!;
  }

  public async addTeamMember(orgId: string, teamId: string, userId: string) {
    const res = await this.pool.query(
      `INSERT INTO team_members (org_id, team_id, user_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (team_id, user_id) DO NOTHING
       RETURNING id, org_id, team_id, user_id, created_at`,
      [orgId, teamId, userId],
    );
    return res.rows[0] ?? null;
  }

  public async listProjects(orgId: string, limit: number, offset: number, status?: string) {
    const values: unknown[] = [orgId];
    let statusClause = '';
    if (status) {
      values.push(status);
      statusClause = `AND p.status = $${values.length}`;
    }
    values.push(limit, offset);

    const res = await this.pool.query(
      `SELECT p.id, p.org_id, p.team_id, p.key, p.name, p.description, p.status,
              p.owner_id, p.start_date, p.due_date, p.created_at, p.updated_at
       FROM projects p
       WHERE p.org_id = $1 AND p.deleted_at IS NULL ${statusClause}
       ORDER BY p.created_at DESC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return res.rows;
  }

  public async createProject(params: {
    orgId: string;
    teamId: string | null;
    key: string;
    name: string;
    description: string;
    ownerId: string;
    startDate: string | null;
    dueDate: string | null;
  }) {
    const res = await this.pool.query(
      `INSERT INTO projects (org_id, team_id, key, name, description, owner_id, start_date, due_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, org_id, team_id, key, name, description, status, owner_id, start_date, due_date, created_at, updated_at`,
      [
        params.orgId,
        params.teamId,
        params.key.toUpperCase(),
        params.name,
        params.description,
        params.ownerId,
        params.startDate,
        params.dueDate,
      ],
    );
    return res.rows[0]!;
  }

  public async listMilestones(orgId: string, projectId?: string) {
    const values: unknown[] = [orgId];
    const projClause = projectId ? 'AND project_id = $2' : '';
    if (projectId) values.push(projectId);

    const res = await this.pool.query(
      `SELECT id, org_id, project_id, title, description, status, due_date, completed_at, created_at, updated_at
       FROM milestones
       WHERE org_id = $1 ${projClause}
       ORDER BY due_date ASC NULLS LAST, created_at ASC`,
      values,
    );
    return res.rows;
  }

  public async createMilestone(params: {
    orgId: string;
    projectId: string;
    title: string;
    description: string;
    dueDate: string | null;
  }) {
    const res = await this.pool.query(
      `INSERT INTO milestones (org_id, project_id, title, description, due_date)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, org_id, project_id, title, description, status, due_date, completed_at, created_at`,
      [params.orgId, params.projectId, params.title, params.description, params.dueDate],
    );
    return res.rows[0]!;
  }

  public async listWorkflowRules(orgId: string) {
    const res = await this.pool.query(
      `SELECT id, org_id, project_id, name, is_active, trigger_event, condition_json, action_json, created_by_id, created_at
       FROM workflow_rules
       WHERE org_id = $1
       ORDER BY created_at DESC`,
      [orgId],
    );
    return res.rows;
  }

  public async createWorkflowRule(params: {
    orgId: string;
    projectId: string | null;
    name: string;
    triggerEvent: string;
    conditionJson: Record<string, unknown>;
    actionJson: Record<string, unknown>;
    createdById: string;
  }) {
    const res = await this.pool.query(
      `INSERT INTO workflow_rules (org_id, project_id, name, trigger_event, condition_json, action_json, created_by_id)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
       RETURNING id, org_id, project_id, name, is_active, trigger_event, condition_json, action_json, created_by_id, created_at`,
      [
        params.orgId,
        params.projectId,
        params.name,
        params.triggerEvent,
        JSON.stringify(params.conditionJson),
        JSON.stringify(params.actionJson),
        params.createdById,
      ],
    );
    return res.rows[0]!;
  }

  public async listNotifications(orgId: string, recipientId: string, limit = 30) {
    const res = await this.pool.query(
      `SELECT id, org_id, recipient_id, type, title, body, entity_type, entity_id, idempotency_key, read_at, created_at
       FROM notifications
       WHERE org_id = $1 AND recipient_id = $2
       ORDER BY created_at DESC
       LIMIT $3`,
      [orgId, recipientId, limit],
    );
    return res.rows;
  }

  public async markNotificationRead(orgId: string, recipientId: string, notificationId: string) {
    const res = await this.pool.query(
      `UPDATE notifications
       SET read_at = NOW()
       WHERE id = $1 AND org_id = $2 AND recipient_id = $3 AND read_at IS NULL
       RETURNING id, read_at`,
      [notificationId, orgId, recipientId],
    );
    return res.rows[0] ?? null;
  }

  public async listActivityTimeline(orgId: string, taskId?: string, limit = 50) {
    const values: unknown[] = [orgId];
    let taskClause = '';
    if (taskId) {
      values.push(taskId);
      taskClause = `AND task_id = $${values.length}`;
    }
    values.push(limit);

    const res = await this.pool.query(
      `SELECT id, org_id, project_id, task_id, actor_id, event_type, payload, created_at
       FROM activity_timeline
       WHERE org_id = $1 ${taskClause}
       ORDER BY created_at DESC
       LIMIT $${values.length}`,
      values,
    );
    return res.rows;
  }

  public async listAuditLogs(orgId: string, limit = 50, offset = 0) {
    const res = await this.pool.query(
      `SELECT id, org_id, actor_id, actor_role, action, resource_type, resource_id,
              request_id, metadata, proposed_by_agent, approved_by_user_id, approved_at, created_at
       FROM audit_logs
       WHERE org_id = $1
       ORDER BY created_at DESC
       LIMIT $2 OFFSET $3`,
      [orgId, limit, offset],
    );
    return res.rows;
  }

  public async insertAuditLog(
    params: {
      orgId: string;
      actorId: string | null;
      actorRole: UserRole;
      action: string;
      resourceType: string;
      resourceId: string | null;
      requestId: string;
      ipAddress?: string | null;
      metadata?: Record<string, unknown>;
      proposedByAgent?: boolean;
      approvedByUserId?: string | null;
      approvedAt?: Date | null;
    },
    db: DbQueryable = this.pool,
  ): Promise<void> {
    await db.query(
      `INSERT INTO audit_logs (
         org_id, actor_id, actor_role, action, resource_type, resource_id,
         request_id, ip_address, metadata, proposed_by_agent, approved_by_user_id, approved_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12)`,
      [
        params.orgId,
        params.actorId,
        params.actorRole,
        params.action,
        params.resourceType,
        params.resourceId,
        params.requestId,
        params.ipAddress ?? null,
        JSON.stringify(params.metadata ?? {}),
        params.proposedByAgent ?? false,
        params.approvedByUserId ?? null,
        params.approvedAt ?? null,
      ],
    );
  }

  public async getAnalyticsSummary(orgId: string) {
    const res = await this.pool.query<{
      total_tasks: number;
      todo_count: number;
      in_progress_count: number;
      in_review_count: number;
      blocked_count: number;
      done_count: number;
      overdue_count: number;
      active_projects: number;
    }>(
      `SELECT
         COUNT(*)::int AS total_tasks,
         COUNT(*) FILTER (WHERE status = 'todo')::int AS todo_count,
         COUNT(*) FILTER (WHERE status = 'in_progress')::int AS in_progress_count,
         COUNT(*) FILTER (WHERE status = 'in_review')::int AS in_review_count,
         COUNT(*) FILTER (WHERE status = 'blocked')::int AS blocked_count,
         COUNT(*) FILTER (WHERE status = 'done')::int AS done_count,
         COUNT(*) FILTER (WHERE due_date IS NOT NULL AND due_date < NOW() AND status <> 'done')::int AS overdue_count,
         (SELECT COUNT(*)::int FROM projects WHERE org_id = $1 AND deleted_at IS NULL AND status = 'active') AS active_projects
       FROM tasks
       WHERE org_id = $1 AND deleted_at IS NULL`,
      [orgId],
    );
    return res.rows[0];
  }
}
