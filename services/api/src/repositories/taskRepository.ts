import type { Pool } from 'pg';
import { withTransaction } from '../db/pool.js';
import { ConflictError, NotFoundError } from '../domain/errors.js';
import type { UserRole } from '../domain/roles.js';

export interface TaskRow {
  id: string;
  org_id: string;
  project_id: string;
  milestone_id: string | null;
  title: string;
  description: string;
  status: string;
  priority: string;
  assignee_id: string | null;
  reporter_id: string;
  due_date: Date | null;
  estimated_hours: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

export class TaskRepository {
  constructor(private readonly pool: Pool) {}

  public async listTasks(params: {
    orgId: string;
    projectId?: string;
    status?: string;
    assigneeId?: string;
    limit: number;
    offset: number;
  }): Promise<TaskRow[]> {
    const values: unknown[] = [params.orgId];
    const filters: string[] = ['org_id = $1', 'deleted_at IS NULL'];

    if (params.projectId) {
      values.push(params.projectId);
      filters.push(`project_id = $${values.length}`);
    }
    if (params.status) {
      values.push(params.status);
      filters.push(`status = $${values.length}`);
    }
    if (params.assigneeId) {
      values.push(params.assigneeId);
      filters.push(`assignee_id = $${values.length}`);
    }

    values.push(params.limit, params.offset);
    const res = await this.pool.query<TaskRow>(
      `SELECT id, org_id, project_id, milestone_id, title, description, status, priority,
              assignee_id, reporter_id, due_date, estimated_hours, version, created_at, updated_at
       FROM tasks
       WHERE ${filters.join(' AND ')}
       ORDER BY updated_at DESC
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return res.rows;
  }

  public async getTaskById(orgId: string, taskId: string): Promise<TaskRow | null> {
    const res = await this.pool.query<TaskRow>(
      `SELECT id, org_id, project_id, milestone_id, title, description, status, priority,
              assignee_id, reporter_id, due_date, estimated_hours, version, created_at, updated_at
       FROM tasks
       WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`,
      [taskId, orgId],
    );
    return res.rows[0] ?? null;
  }

  public async createTask(params: {
    orgId: string;
    projectId: string;
    milestoneId: string | null;
    title: string;
    description: string;
    status: string;
    priority: string;
    assigneeId: string | null;
    reporterId: string;
    actorRole: UserRole;
    dueDate: Date | null;
    estimatedHours: number | null;
    requestId: string;
  }): Promise<TaskRow> {
    return withTransaction(this.pool, async (client) => {
      const res = await client.query<TaskRow>(
        `INSERT INTO tasks (
           org_id, project_id, milestone_id, title, description, status, priority,
           assignee_id, reporter_id, due_date, estimated_hours, version
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1)
         RETURNING id, org_id, project_id, milestone_id, title, description, status, priority,
                   assignee_id, reporter_id, due_date, estimated_hours, version, created_at, updated_at`,
        [
          params.orgId,
          params.projectId,
          params.milestoneId,
          params.title,
          params.description,
          params.status,
          params.priority,
          params.assigneeId,
          params.reporterId,
          params.dueDate,
          params.estimatedHours,
        ],
      );
      const task = res.rows[0]!;

      await client.query(
        `INSERT INTO activity_timeline (org_id, project_id, task_id, actor_id, event_type, payload)
         VALUES ($1, $2, $3, $4, 'task.created', $5::jsonb)`,
        [
          params.orgId,
          params.projectId,
          task.id,
          params.reporterId,
          JSON.stringify({ title: task.title, status: task.status, version: task.version }),
        ],
      );

      await client.query(
        `INSERT INTO audit_logs (
           org_id, actor_id, actor_role, action, resource_type, resource_id, request_id, metadata
         )
         VALUES ($1, $2, $3, 'task.created', 'task', $4, $5, $6::jsonb)`,
        [
          params.orgId,
          params.reporterId,
          params.actorRole,
          task.id,
          params.requestId,
          JSON.stringify({ projectId: params.projectId, version: task.version }),
        ],
      );

      return task;
    });
  }

  /**
   * Mandatory Capstone Challenge:
   * Atomic optimistic concurrency control inside a PostgreSQL transaction.
   * Updates only if (id, org_id, version) match; increments version; records immutable
   * activity_timeline + audit_logs in the same transaction; returns 409 Conflict with
   * latest task state on version mismatch.
   */
  public async updateTaskOptimistic(params: {
    orgId: string;
    taskId: string;
    expectedVersion: number;
    actorId: string;
    actorRole: UserRole;
    requestId: string;
    proposedByAgent?: boolean;
    approvedByUserId?: string | null;
    approvedAt?: Date | null;
    patch: {
      title?: string;
      description?: string;
      status?: string;
      priority?: string;
      assigneeId?: string | null;
      milestoneId?: string | null;
      dueDate?: Date | null;
      estimatedHours?: number | null;
    };
  }): Promise<{ task: TaskRow; previousTask: TaskRow }> {
    return withTransaction(this.pool, async (client) => {
      const currentRes = await client.query<TaskRow>(
        `SELECT id, org_id, project_id, milestone_id, title, description, status, priority,
                assignee_id, reporter_id, due_date, estimated_hours, version, created_at, updated_at
         FROM tasks
         WHERE id = $1 AND org_id = $2 AND deleted_at IS NULL`,
        [params.taskId, params.orgId],
      );
      const current = currentRes.rows[0];
      if (!current) {
        throw new NotFoundError('Task not found');
      }

      if (current.version !== params.expectedVersion) {
        throw new ConflictError('Task was modified concurrently. Refresh and retry.', {
          expectedVersion: params.expectedVersion,
          currentVersion: current.version,
          latestTask: current,
        });
      }

      const nextTitle = params.patch.title ?? current.title;
      const nextDescription = params.patch.description ?? current.description;
      const nextStatus = params.patch.status ?? current.status;
      const nextPriority = params.patch.priority ?? current.priority;
      const nextAssigneeId =
        params.patch.assigneeId !== undefined ? params.patch.assigneeId : current.assignee_id;
      const nextMilestoneId =
        params.patch.milestoneId !== undefined ? params.patch.milestoneId : current.milestone_id;
      const nextDueDate =
        params.patch.dueDate !== undefined ? params.patch.dueDate : current.due_date;
      const nextEstimatedHours =
        params.patch.estimatedHours !== undefined
          ? params.patch.estimatedHours
          : current.estimated_hours;

      const updatedRes = await client.query<TaskRow>(
        `UPDATE tasks
         SET title = $4,
             description = $5,
             status = $6,
             priority = $7,
             assignee_id = $8,
             milestone_id = $9,
             due_date = $10,
             estimated_hours = $11,
             version = version + 1,
             updated_at = NOW()
         WHERE id = $1 AND org_id = $2 AND version = $3 AND deleted_at IS NULL
         RETURNING id, org_id, project_id, milestone_id, title, description, status, priority,
                   assignee_id, reporter_id, due_date, estimated_hours, version, created_at, updated_at`,
        [
          params.taskId,
          params.orgId,
          params.expectedVersion,
          nextTitle,
          nextDescription,
          nextStatus,
          nextPriority,
          nextAssigneeId,
          nextMilestoneId,
          nextDueDate,
          nextEstimatedHours,
        ],
      );

      const updated = updatedRes.rows[0];
      if (!updated) {
        const latest = await this.getTaskById(params.orgId, params.taskId);
        throw new ConflictError('Task was modified concurrently. Refresh and retry.', {
          expectedVersion: params.expectedVersion,
          currentVersion: latest?.version ?? null,
          latestTask: latest,
        });
      }

      await client.query(
        `INSERT INTO activity_timeline (org_id, project_id, task_id, actor_id, event_type, payload)
         VALUES ($1, $2, $3, $4, 'task.updated', $5::jsonb)`,
        [
          params.orgId,
          updated.project_id,
          updated.id,
          params.actorId,
          JSON.stringify({
            previousVersion: current.version,
            newVersion: updated.version,
            changes: params.patch,
          }),
        ],
      );

      await client.query(
        `INSERT INTO audit_logs (
           org_id, actor_id, actor_role, action, resource_type, resource_id,
           request_id, metadata, proposed_by_agent, approved_by_user_id, approved_at
         )
         VALUES ($1, $2, $3, 'task.updated', 'task', $4, $5, $6::jsonb, $7, $8, $9)`,
        [
          params.orgId,
          params.actorId,
          params.actorRole,
          updated.id,
          params.requestId,
          JSON.stringify({
            fromVersion: current.version,
            toVersion: updated.version,
            statusChanged: current.status !== updated.status,
          }),
          params.proposedByAgent ?? false,
          params.approvedByUserId ?? null,
          params.approvedAt ?? null,
        ],
      );

      return { task: updated, previousTask: current };
    });
  }

  public async listSubtasks(orgId: string, taskId: string) {
    const res = await this.pool.query(
      `SELECT id, org_id, task_id, title, is_completed, assignee_id, position, created_at, updated_at
       FROM subtasks
       WHERE org_id = $1 AND task_id = $2
       ORDER BY position ASC, created_at ASC`,
      [orgId, taskId],
    );
    return res.rows;
  }

  public async createSubtask(params: {
    orgId: string;
    taskId: string;
    title: string;
    assigneeId: string | null;
    position: number;
  }) {
    const res = await this.pool.query(
      `INSERT INTO subtasks (org_id, task_id, title, assignee_id, position)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, org_id, task_id, title, is_completed, assignee_id, position, created_at`,
      [params.orgId, params.taskId, params.title, params.assigneeId, params.position],
    );
    return res.rows[0]!;
  }

  public async toggleSubtask(orgId: string, taskId: string, subtaskId: string, isCompleted: boolean) {
    const res = await this.pool.query(
      `UPDATE subtasks
       SET is_completed = $4, updated_at = NOW()
       WHERE id = $1 AND org_id = $2 AND task_id = $3
       RETURNING id, org_id, task_id, title, is_completed, assignee_id, position, updated_at`,
      [subtaskId, orgId, taskId, isCompleted],
    );
    return res.rows[0] ?? null;
  }

  public async listComments(orgId: string, taskId: string) {
    const res = await this.pool.query(
      `SELECT c.id, c.org_id, c.task_id, c.author_id, u.full_name AS author_name, c.body, c.created_at, c.updated_at
       FROM comments c
       INNER JOIN users u ON u.id = c.author_id
       WHERE c.org_id = $1 AND c.task_id = $2 AND c.deleted_at IS NULL
       ORDER BY c.created_at ASC`,
      [orgId, taskId],
    );
    return res.rows;
  }

  public async createComment(params: {
    orgId: string;
    taskId: string;
    authorId: string;
    body: string;
  }) {
    const res = await this.pool.query(
      `INSERT INTO comments (org_id, task_id, author_id, body)
       VALUES ($1, $2, $3, $4)
       RETURNING id, org_id, task_id, author_id, body, created_at`,
      [params.orgId, params.taskId, params.authorId, params.body],
    );
    return res.rows[0]!;
  }

  public async listAttachments(orgId: string, taskId: string) {
    const res = await this.pool.query(
      `SELECT id, org_id, task_id, uploaded_by_id, file_name, mime_type, size_bytes, storage_key, checksum_sha256, created_at
       FROM attachments
       WHERE org_id = $1 AND task_id = $2 AND deleted_at IS NULL
       ORDER BY created_at DESC`,
      [orgId, taskId],
    );
    return res.rows;
  }

  public async createAttachment(params: {
    orgId: string;
    taskId: string;
    uploadedById: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    storageKey: string;
    checksumSha256: string;
  }) {
    const res = await this.pool.query(
      `INSERT INTO attachments (org_id, task_id, uploaded_by_id, file_name, mime_type, size_bytes, storage_key, checksum_sha256)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, org_id, task_id, uploaded_by_id, file_name, mime_type, size_bytes, storage_key, checksum_sha256, created_at`,
      [
        params.orgId,
        params.taskId,
        params.uploadedById,
        params.fileName,
        params.mimeType,
        params.sizeBytes,
        params.storageKey,
        params.checksumSha256,
      ],
    );
    return res.rows[0]!;
  }
}
