import { NotFoundError, ValidationError } from '../domain/errors.js';
import type { UserRole } from '../domain/roles.js';
import type { BillingProvider, StorageProvider } from '../infra/providers.js';
import type { JobQueueAdapter } from '../infra/queue.js';
import type { TenantRealtimeBroker } from '../infra/realtime.js';
import { logWarn } from '../middleware/logger.js';
import type { TaskRepository, TaskRow } from '../repositories/taskRepository.js';
import type { WorkspaceRepository } from '../repositories/workspaceRepository.js';
import type { AiIngestionService } from './aiIngestionService.js';

export class CoreModulesService {
  constructor(
    private readonly workspaceRepo: WorkspaceRepository,
    private readonly taskRepo: TaskRepository,
    private readonly queue: JobQueueAdapter,
    private readonly realtime: TenantRealtimeBroker,
    private readonly storage: StorageProvider,
    private readonly billing: BillingProvider,
    private readonly aiIngestion: AiIngestionService,
    private readonly aiEnabled: boolean,
  ) {}

  public async getOrganisation(orgId: string) {
    const org = await this.workspaceRepo.getOrganisation(orgId);
    if (!org) throw new NotFoundError('Organisation not found');
    return org;
  }

  public async upgradePlan(params: {
    orgId: string;
    plan: 'free' | 'pro' | 'enterprise';
    actorId: string;
    actorRole: UserRole;
    requestId: string;
  }) {
    const sub = await this.billing.changePlan({ orgId: params.orgId, plan: params.plan });
    const updated = await this.workspaceRepo.updateOrganisationPlan(
      params.orgId,
      params.plan,
      sub.subscriptionId,
    );
    await this.workspaceRepo.insertAuditLog({
      orgId: params.orgId,
      actorId: params.actorId,
      actorRole: params.actorRole,
      action: 'org.plan_updated',
      resourceType: 'organisation',
      resourceId: params.orgId,
      requestId: params.requestId,
      metadata: { plan: params.plan, subscriptionId: sub.subscriptionId },
    });
    return { organisation: updated, billing: sub };
  }

  public listMembers(orgId: string) {
    return this.workspaceRepo.listOrgMembers(orgId);
  }

  public listTeams(orgId: string) {
    return this.workspaceRepo.listTeams(orgId);
  }

  public async createTeam(params: {
    orgId: string;
    name: string;
    description: string;
    actorId: string;
    actorRole: UserRole;
    requestId: string;
  }) {
    const team = await this.workspaceRepo.createTeam({
      orgId: params.orgId,
      name: params.name,
      description: params.description,
      createdByUserId: params.actorId,
    });
    await this.workspaceRepo.insertAuditLog({
      orgId: params.orgId,
      actorId: params.actorId,
      actorRole: params.actorRole,
      action: 'team.created',
      resourceType: 'team',
      resourceId: team.id,
      requestId: params.requestId,
    });
    return team;
  }

  public addTeamMember(orgId: string, teamId: string, userId: string) {
    return this.workspaceRepo.addTeamMember(orgId, teamId, userId);
  }

  public listProjects(orgId: string, limit: number, offset: number, status?: string) {
    return this.workspaceRepo.listProjects(orgId, limit, offset, status);
  }

  public async createProject(params: {
    orgId: string;
    teamId: string | null;
    key: string;
    name: string;
    description: string;
    actorId: string;
    actorRole: UserRole;
    startDate: string | null;
    dueDate: string | null;
    requestId: string;
  }) {
    const project = await this.workspaceRepo.createProject({
      orgId: params.orgId,
      teamId: params.teamId,
      key: params.key,
      name: params.name,
      description: params.description,
      ownerId: params.actorId,
      startDate: params.startDate,
      dueDate: params.dueDate,
    });

    await this.workspaceRepo.insertAuditLog({
      orgId: params.orgId,
      actorId: params.actorId,
      actorRole: params.actorRole,
      action: 'project.created',
      resourceType: 'project',
      resourceId: project.id,
      requestId: params.requestId,
      metadata: { key: project.key },
    });

    await this.safeIndexDocument({
      orgId: params.orgId,
      sourceType: 'project',
      sourceId: project.id,
      title: `${project.key}: ${project.name}`,
      content: project.description || project.name,
      allowedRoles: ['org_owner', 'project_manager', 'team_member', 'auditor'],
    });

    this.realtime.publish(params.orgId, 'project.created', { project });
    return project;
  }

  public listMilestones(orgId: string, projectId?: string) {
    return this.workspaceRepo.listMilestones(orgId, projectId);
  }

  public createMilestone(params: {
    orgId: string;
    projectId: string;
    title: string;
    description: string;
    dueDate: string | null;
  }) {
    return this.workspaceRepo.createMilestone(params);
  }

  public listTasks(params: {
    orgId: string;
    projectId?: string;
    status?: string;
    assigneeId?: string;
    limit: number;
    offset: number;
  }) {
    return this.taskRepo.listTasks(params);
  }

  public async getTask(orgId: string, taskId: string): Promise<TaskRow> {
    const task = await this.taskRepo.getTaskById(orgId, taskId);
    if (!task) throw new NotFoundError('Task not found');
    return task;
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
    actorId: string;
    actorRole: UserRole;
    dueDate: Date | null;
    estimatedHours: number | null;
    requestId: string;
  }) {
    const task = await this.taskRepo.createTask({
      orgId: params.orgId,
      projectId: params.projectId,
      milestoneId: params.milestoneId,
      title: params.title,
      description: params.description,
      status: params.status,
      priority: params.priority,
      assigneeId: params.assigneeId,
      reporterId: params.actorId,
      actorRole: params.actorRole,
      dueDate: params.dueDate,
      estimatedHours: params.estimatedHours,
      requestId: params.requestId,
    });

    await this.safeIndexDocument({
      orgId: params.orgId,
      sourceType: 'task',
      sourceId: task.id,
      title: task.title,
      content: `${task.description}\nStatus: ${task.status}\nPriority: ${task.priority}`,
      allowedRoles: ['org_owner', 'project_manager', 'team_member', 'auditor'],
    });

    if (task.assignee_id) {
      await this.queue.enqueueNotification({
        orgId: params.orgId,
        recipientId: task.assignee_id,
        type: 'task.assigned',
        title: `Assigned: ${task.title}`,
        body: `You were assigned task "${task.title}" (priority: ${task.priority}).`,
        entityType: 'task',
        entityId: task.id,
        idempotencyKey: `notify:task:${task.id}:v${task.version}:${task.assignee_id}`,
      });
    }

    this.realtime.publish(params.orgId, 'task.created', { task });
    return task;
  }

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
  }) {
    const { task, previousTask } = await this.taskRepo.updateTaskOptimistic(params);

    await this.safeIndexDocument({
      orgId: params.orgId,
      sourceType: 'task',
      sourceId: task.id,
      title: task.title,
      content: `${task.description}\nStatus: ${task.status}\nPriority: ${task.priority}`,
      allowedRoles: ['org_owner', 'project_manager', 'team_member', 'auditor'],
    });

    // Notify assignee or reporter with deterministic idempotency key per version
    const recipientId = task.assignee_id ?? task.reporter_id;
    await this.queue.enqueueNotification({
      orgId: params.orgId,
      recipientId,
      type: 'task.updated',
      title: `Updated: ${task.title}`,
      body: `Task status is now "${task.status}" (v${task.version}).`,
      entityType: 'task',
      entityId: task.id,
      idempotencyKey: `notify:task:${task.id}:v${task.version}:${recipientId}`,
    });

    // Evaluate workflow rules on status change
    if (previousTask.status !== task.status) {
      await this.evaluateWorkflowRules(params.orgId, task, 'task.status_changed');
    }

    this.realtime.publish(params.orgId, 'task.updated', { task });
    return task;
  }

  public listSubtasks(orgId: string, taskId: string) {
    return this.taskRepo.listSubtasks(orgId, taskId);
  }

  public createSubtask(params: {
    orgId: string;
    taskId: string;
    title: string;
    assigneeId: string | null;
    position: number;
  }) {
    return this.taskRepo.createSubtask(params);
  }

  public async toggleSubtask(
    orgId: string,
    taskId: string,
    subtaskId: string,
    isCompleted: boolean,
  ) {
    const updated = await this.taskRepo.toggleSubtask(orgId, taskId, subtaskId, isCompleted);
    if (!updated) throw new NotFoundError('Subtask not found');
    return updated;
  }

  public listComments(orgId: string, taskId: string) {
    return this.taskRepo.listComments(orgId, taskId);
  }

  public async createComment(params: {
    orgId: string;
    taskId: string;
    authorId: string;
    body: string;
  }) {
    const task = await this.getTask(params.orgId, params.taskId);
    const comment = await this.taskRepo.createComment(params);

    await this.safeIndexDocument({
      orgId: params.orgId,
      sourceType: 'comment',
      sourceId: comment.id,
      title: `Comment on ${task.title}`,
      content: params.body,
      allowedRoles: ['org_owner', 'project_manager', 'team_member', 'auditor'],
    });

    this.realtime.publish(params.orgId, 'comment.created', {
      taskId: params.taskId,
      comment,
    });
    return comment;
  }

  public listAttachments(orgId: string, taskId: string) {
    return this.taskRepo.listAttachments(orgId, taskId);
  }

  public async uploadAttachment(params: {
    orgId: string;
    taskId: string;
    uploadedById: string;
    fileName: string;
    mimeType: string;
    contentBase64: string;
  }) {
    await this.getTask(params.orgId, params.taskId);
    const buffer = Buffer.from(params.contentBase64, 'base64');
    if (buffer.byteLength === 0 || buffer.byteLength > 5 * 1024 * 1024) {
      throw new ValidationError('Attachment must be between 1 byte and 5 MB');
    }

    const stored = await this.storage.putObject({
      orgId: params.orgId,
      fileName: params.fileName,
      content: buffer,
    });

    return this.taskRepo.createAttachment({
      orgId: params.orgId,
      taskId: params.taskId,
      uploadedById: params.uploadedById,
      fileName: params.fileName,
      mimeType: params.mimeType,
      sizeBytes: stored.sizeBytes,
      storageKey: stored.storageKey,
      checksumSha256: stored.checksumSha256,
    });
  }

  public listWorkflowRules(orgId: string) {
    return this.workspaceRepo.listWorkflowRules(orgId);
  }

  public createWorkflowRule(params: {
    orgId: string;
    projectId: string | null;
    name: string;
    triggerEvent: string;
    conditionJson: Record<string, unknown>;
    actionJson: Record<string, unknown>;
    createdById: string;
  }) {
    return this.workspaceRepo.createWorkflowRule(params);
  }

  public listNotifications(orgId: string, recipientId: string) {
    return this.workspaceRepo.listNotifications(orgId, recipientId);
  }

  public async markNotificationRead(orgId: string, recipientId: string, notificationId: string) {
    const updated = await this.workspaceRepo.markNotificationRead(
      orgId,
      recipientId,
      notificationId,
    );
    if (!updated) throw new NotFoundError('Notification not found or already read');
    return updated;
  }

  public listActivityTimeline(orgId: string, taskId?: string) {
    return this.workspaceRepo.listActivityTimeline(orgId, taskId);
  }

  public listAuditLogs(orgId: string, limit: number, offset: number) {
    return this.workspaceRepo.listAuditLogs(orgId, limit, offset);
  }

  public getAnalyticsSummary(orgId: string) {
    return this.workspaceRepo.getAnalyticsSummary(orgId);
  }

  private async evaluateWorkflowRules(orgId: string, task: TaskRow, triggerEvent: string) {
    const rules = await this.workspaceRepo.listWorkflowRules(orgId);
    for (const rule of rules) {
      if (!rule.is_active || rule.trigger_event !== triggerEvent) continue;
      if (rule.project_id && rule.project_id !== task.project_id) continue;

      const cond = rule.condition_json as Record<string, unknown>;
      if (cond.status && cond.status !== task.status) continue;

      const action = rule.action_json as Record<string, unknown>;
      if (action.type === 'notify_reporter') {
        await this.queue.enqueueNotification({
          orgId,
          recipientId: task.reporter_id,
          type: 'workflow.triggered',
          title: `Rule "${rule.name}" triggered`,
          body: `Task "${task.title}" matched workflow condition (${task.status}).`,
          entityType: 'task',
          entityId: task.id,
          idempotencyKey: `notify:workflow:${rule.id}:task:${task.id}:v${task.version}`,
        });
      }
    }
  }

  private async safeIndexDocument(params: {
    orgId: string;
    sourceType: 'task' | 'comment' | 'project' | 'milestone';
    sourceId: string;
    title: string;
    content: string;
    allowedRoles: UserRole[];
  }): Promise<void> {
    if (!this.aiEnabled) return;
    try {
      await this.aiIngestion.ingestDocument(params);
    } catch (error) {
      // Graceful degradation: core CRUD must succeed even if AI indexing fails.
      logWarn('ai_background_indexing_skipped', {
        orgId: params.orgId,
        sourceType: params.sourceType,
        sourceId: params.sourceId,
        error: error instanceof Error ? error.message : 'unknown',
      });
    }
  }
}
