import { Router, type RequestHandler } from 'express';
import type { AiController } from '../controllers/aiController.js';
import type { AuthController } from '../controllers/authController.js';
import type { TaskController } from '../controllers/taskController.js';
import type { WorkspaceController } from '../controllers/workspaceController.js';
import { requirePermission, requireTenantMatch } from '../middleware/auth.js';

export interface V1RouterDeps {
  authenticate: RequestHandler;
  authController: AuthController;
  workspaceController: WorkspaceController;
  taskController: TaskController;
  aiController: AiController;
}

export function createV1Router(deps: V1RouterDeps): Router {
  const router = Router();
  const { authenticate, authController, workspaceController, taskController, aiController } = deps;

  // --- Auth & Invitations ---
  router.post('/auth/register', authController.register);
  router.post('/auth/login', authController.login);
  router.post('/auth/refresh', authController.refresh);
  router.post('/auth/logout', authController.logout);
  router.post('/invitations/accept', authController.acceptInvitation);
  router.get('/auth/me', authenticate, authController.me);

  router.get(
    '/invitations',
    authenticate,
    requirePermission('invitation:read'),
    authController.listInvitations,
  );
  router.post(
    '/invitations',
    authenticate,
    requirePermission('invitation:manage'),
    authController.createInvitation,
  );

  // --- Organisations & Teams ---
  router.get(
    '/orgs/current',
    authenticate,
    requirePermission('org:read'),
    workspaceController.getCurrentOrg,
  );
  router.get(
    '/orgs/:orgId',
    authenticate,
    requireTenantMatch('orgId'),
    requirePermission('org:read'),
    workspaceController.getCurrentOrg,
  );
  router.post(
    '/orgs/current/plan',
    authenticate,
    requirePermission('org:manage'),
    workspaceController.upgradePlan,
  );
  router.get(
    '/members',
    authenticate,
    requirePermission('org:read'),
    workspaceController.listMembers,
  );
  router.get(
    '/teams',
    authenticate,
    requirePermission('team:read'),
    workspaceController.listTeams,
  );
  router.post(
    '/teams',
    authenticate,
    requirePermission('team:manage'),
    workspaceController.createTeam,
  );
  router.post(
    '/teams/:teamId/members',
    authenticate,
    requirePermission('team:manage'),
    workspaceController.addTeamMember,
  );

  // --- Projects & Milestones ---
  router.get(
    '/projects',
    authenticate,
    requirePermission('project:read'),
    workspaceController.listProjects,
  );
  router.post(
    '/projects',
    authenticate,
    requirePermission('project:write'),
    workspaceController.createProject,
  );
  router.get(
    '/milestones',
    authenticate,
    requirePermission('milestone:read'),
    workspaceController.listMilestones,
  );
  router.post(
    '/milestones',
    authenticate,
    requirePermission('milestone:write'),
    workspaceController.createMilestone,
  );

  // --- Tasks, Subtasks, Comments & Attachments ---
  router.get(
    '/tasks',
    authenticate,
    requirePermission('task:read'),
    taskController.listTasks,
  );
  router.post(
    '/tasks',
    authenticate,
    requirePermission('task:write'),
    taskController.createTask,
  );
  router.get(
    '/tasks/:taskId',
    authenticate,
    requirePermission('task:read'),
    taskController.getTask,
  );
  router.patch(
    '/tasks/:taskId',
    authenticate,
    requirePermission('task:write'),
    taskController.updateTask,
  );
  router.get(
    '/tasks/:taskId/subtasks',
    authenticate,
    requirePermission('task:read'),
    taskController.listSubtasks,
  );
  router.post(
    '/tasks/:taskId/subtasks',
    authenticate,
    requirePermission('task:write'),
    taskController.createSubtask,
  );
  router.patch(
    '/tasks/:taskId/subtasks/:subtaskId',
    authenticate,
    requirePermission('task:write'),
    taskController.toggleSubtask,
  );
  router.get(
    '/tasks/:taskId/comments',
    authenticate,
    requirePermission('comment:read'),
    taskController.listComments,
  );
  router.post(
    '/tasks/:taskId/comments',
    authenticate,
    requirePermission('comment:write'),
    taskController.createComment,
  );
  router.get(
    '/tasks/:taskId/attachments',
    authenticate,
    requirePermission('attachment:read'),
    taskController.listAttachments,
  );
  router.post(
    '/tasks/:taskId/attachments',
    authenticate,
    requirePermission('attachment:write'),
    taskController.uploadAttachment,
  );

  // --- Workflow Rules, Notifications, Activity, Audit & Analytics ---
  router.get(
    '/workflow-rules',
    authenticate,
    requirePermission('workflow:read'),
    workspaceController.listWorkflowRules,
  );
  router.post(
    '/workflow-rules',
    authenticate,
    requirePermission('workflow:manage'),
    workspaceController.createWorkflowRule,
  );
  router.get(
    '/notifications',
    authenticate,
    requirePermission('notification:read'),
    workspaceController.listNotifications,
  );
  router.post(
    '/notifications/:notificationId/read',
    authenticate,
    requirePermission('notification:write'),
    workspaceController.markNotificationRead,
  );
  router.get(
    '/activity',
    authenticate,
    requirePermission('task:read'),
    workspaceController.listActivity,
  );
  router.get(
    '/audit-logs',
    authenticate,
    requirePermission('audit:read'),
    workspaceController.listAuditLogs,
  );
  router.get(
    '/analytics/summary',
    authenticate,
    requirePermission('analytics:read'),
    workspaceController.getAnalytics,
  );

  // --- Real-time SSE & Webhooks ---
  router.get('/events/stream', authenticate, workspaceController.streamEvents);
  router.get(
    '/webhooks/endpoints',
    authenticate,
    requirePermission('webhook:manage'),
    workspaceController.listWebhookEndpoints,
  );
  router.post(
    '/webhooks/endpoints',
    authenticate,
    requirePermission('webhook:manage'),
    workspaceController.createWebhookEndpoint,
  );
  router.post('/webhooks/inbound/:provider', workspaceController.receiveInboundWebhook);

  // --- AI Assistant & HITL Governance ---
  router.get('/ai/status', authenticate, requirePermission('ai:query'), aiController.status);
  router.post('/ai/query', authenticate, requirePermission('ai:query'), aiController.query);
  router.post(
    '/ai/query/stream',
    authenticate,
    requirePermission('ai:query'),
    aiController.streamQuery,
  );
  router.post('/ai/triage', authenticate, requirePermission('ai:query'), aiController.triage);
  router.post('/ai/feedback', authenticate, requirePermission('ai:query'), aiController.feedback);
  router.post(
    '/ai/proposals',
    authenticate,
    requirePermission('ai:query'),
    aiController.createProposal,
  );
  router.get(
    '/ai/proposals',
    authenticate,
    requirePermission('ai:query'),
    aiController.listProposals,
  );
  router.post(
    '/ai/proposals/:proposalId/decision',
    authenticate,
    requirePermission('ai:approve_action'),
    aiController.decideProposal,
  );
  router.post('/ai/agent/run', authenticate, requirePermission('ai:query'), aiController.runAgent);

  return router;
}
