import { z } from 'zod';
import { userRoleSchema } from '../domain/roles.js';

export const paginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});

export const registerOrgSchema = z.object({
  orgName: z.string().trim().min(2).max(160),
  orgSlug: z
    .string()
    .trim()
    .min(2)
    .max(100)
    .regex(/^[a-z0-9-]+$/i, 'Slug may only contain letters, numbers, and hyphens'),
  email: z.string().trim().email().max(320),
  password: z.string().min(8).max(128),
  fullName: z.string().trim().min(2).max(160),
});

export const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
  orgSlug: z.string().trim().optional(),
});

export const createInvitationSchema = z.object({
  email: z.string().trim().email().max(320),
  role: z.enum(['org_owner', 'project_manager', 'team_member', 'auditor']),
});

export const acceptInvitationSchema = z.object({
  token: z.string().min(16),
  fullName: z.string().trim().min(2).max(160),
  password: z.string().min(8).max(128),
});

export const upgradePlanSchema = z.object({
  plan: z.enum(['free', 'pro', 'enterprise']),
});

export const createTeamSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().max(1000).default(''),
});

export const addTeamMemberSchema = z.object({
  userId: z.string().uuid(),
});

export const createProjectSchema = z.object({
  teamId: z.string().uuid().nullable().optional().default(null),
  key: z
    .string()
    .trim()
    .min(2)
    .max(24)
    .regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().trim().min(2).max(180),
  description: z.string().max(5000).default(''),
  startDate: z.string().nullable().optional().default(null),
  dueDate: z.string().nullable().optional().default(null),
});

export const createMilestoneSchema = z.object({
  projectId: z.string().uuid(),
  title: z.string().trim().min(2).max(200),
  description: z.string().max(5000).default(''),
  dueDate: z.string().nullable().optional().default(null),
});

export const createTaskSchema = z.object({
  projectId: z.string().uuid(),
  milestoneId: z.string().uuid().nullable().optional().default(null),
  title: z.string().trim().min(1).max(260),
  description: z.string().max(20000).default(''),
  status: z.enum(['todo', 'in_progress', 'in_review', 'blocked', 'done']).default('todo'),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).default('medium'),
  assigneeId: z.string().uuid().nullable().optional().default(null),
  dueDate: z.string().datetime().nullable().optional().default(null),
  estimatedHours: z.number().min(0).max(5000).nullable().optional().default(null),
});

export const updateTaskSchema = z.object({
  version: z.number().int().min(1),
  title: z.string().trim().min(1).max(260).optional(),
  description: z.string().max(20000).optional(),
  status: z.enum(['todo', 'in_progress', 'in_review', 'blocked', 'done']).optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  milestoneId: z.string().uuid().nullable().optional(),
  dueDate: z.string().datetime().nullable().optional(),
  estimatedHours: z.number().min(0).max(5000).nullable().optional(),
});

export const createSubtaskSchema = z.object({
  title: z.string().trim().min(1).max(240),
  assigneeId: z.string().uuid().nullable().optional().default(null),
  position: z.number().int().min(0).default(0),
});

export const toggleSubtaskSchema = z.object({
  isCompleted: z.boolean(),
});

export const createCommentSchema = z.object({
  body: z.string().trim().min(1).max(10000),
});

export const uploadAttachmentSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(128).default('application/octet-stream'),
  contentBase64: z.string().min(1),
});

export const createWorkflowRuleSchema = z.object({
  projectId: z.string().uuid().nullable().optional().default(null),
  name: z.string().trim().min(2).max(160),
  triggerEvent: z.string().trim().min(2).max(80),
  conditionJson: z.record(z.unknown()).default({}),
  actionJson: z.record(z.unknown()).default({}),
});

export const createWebhookEndpointSchema = z.object({
  url: z.string().url(),
  secret: z.string().min(12).max(255),
  events: z.array(z.string().min(1)).min(1),
});

export const aiQuerySchema = z.object({
  question: z.string().trim().min(1).max(8000),
});

export const aiTriageSchema = z.object({
  title: z.string().trim().min(1).max(400),
  description: z.string().max(8000).default(''),
});

export const aiFeedbackSchema = z.object({
  conversationId: z.string().min(1).max(128),
  messageId: z.string().min(1).max(128),
  rating: z.enum(['up', 'down']),
  correctionText: z.string().max(2000).optional(),
});

export const aiProposalSchema = z.object({
  agentThreadId: z.string().min(1).max(128),
  toolName: z.string().min(1).max(80),
  targetTaskId: z.string().uuid(),
  proposedStatus: z.enum(['todo', 'in_progress', 'in_review', 'blocked', 'done']).optional(),
  proposedAssigneeId: z.string().uuid().nullable().optional(),
  reason: z.string().trim().min(3).max(1000),
  idempotencyKey: z.string().min(6).max(255),
});

export const aiProposalDecisionSchema = z.object({
  decision: z.enum(['approve', 'reject', 'compensate']),
});

export const aiAgentRunSchema = z.object({
  goal: z.string().trim().min(3).max(4000),
  threadId: z.string().min(1).max(128).optional(),
  roleOverride: userRoleSchema.optional(),
});
