import { z } from 'zod';

export const USER_ROLES = [
  'platform_admin',
  'org_owner',
  'project_manager',
  'team_member',
  'auditor',
] as const;

export type UserRole = (typeof USER_ROLES)[number];

export const userRoleSchema = z.enum(USER_ROLES);

export const AI_SOURCE_TYPES = [
  'task',
  'comment',
  'project',
  'milestone',
  'attachment_text',
  'runbook',
] as const;

export type AiSourceType = (typeof AI_SOURCE_TYPES)[number];

export const aiSourceTypeSchema = z.enum(AI_SOURCE_TYPES);
