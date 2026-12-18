import type { UserRole } from './roles.js';

export type Permission =
  | 'org:read'
  | 'org:manage'
  | 'team:read'
  | 'team:manage'
  | 'invitation:read'
  | 'invitation:manage'
  | 'project:read'
  | 'project:write'
  | 'milestone:read'
  | 'milestone:write'
  | 'task:read'
  | 'task:write'
  | 'comment:read'
  | 'comment:write'
  | 'attachment:read'
  | 'attachment:write'
  | 'workflow:read'
  | 'workflow:manage'
  | 'notification:read'
  | 'notification:write'
  | 'analytics:read'
  | 'audit:read'
  | 'webhook:manage'
  | 'ai:query'
  | 'ai:approve_action';

const ROLE_PERMISSIONS: Record<UserRole, ReadonlySet<Permission>> = {
  platform_admin: new Set<Permission>([
    'org:read',
    'org:manage',
    'team:read',
    'team:manage',
    'invitation:read',
    'invitation:manage',
    'project:read',
    'project:write',
    'milestone:read',
    'milestone:write',
    'task:read',
    'task:write',
    'comment:read',
    'comment:write',
    'attachment:read',
    'attachment:write',
    'workflow:read',
    'workflow:manage',
    'notification:read',
    'notification:write',
    'analytics:read',
    'audit:read',
    'webhook:manage',
    'ai:query',
    'ai:approve_action',
  ]),
  org_owner: new Set<Permission>([
    'org:read',
    'org:manage',
    'team:read',
    'team:manage',
    'invitation:read',
    'invitation:manage',
    'project:read',
    'project:write',
    'milestone:read',
    'milestone:write',
    'task:read',
    'task:write',
    'comment:read',
    'comment:write',
    'attachment:read',
    'attachment:write',
    'workflow:read',
    'workflow:manage',
    'notification:read',
    'notification:write',
    'analytics:read',
    'audit:read',
    'webhook:manage',
    'ai:query',
    'ai:approve_action',
  ]),
  project_manager: new Set<Permission>([
    'org:read',
    'team:read',
    'team:manage',
    'invitation:read',
    'project:read',
    'project:write',
    'milestone:read',
    'milestone:write',
    'task:read',
    'task:write',
    'comment:read',
    'comment:write',
    'attachment:read',
    'attachment:write',
    'workflow:read',
    'workflow:manage',
    'notification:read',
    'notification:write',
    'analytics:read',
    'ai:query',
    'ai:approve_action',
  ]),
  team_member: new Set<Permission>([
    'org:read',
    'team:read',
    'project:read',
    'milestone:read',
    'task:read',
    'task:write',
    'comment:read',
    'comment:write',
    'attachment:read',
    'attachment:write',
    'workflow:read',
    'notification:read',
    'notification:write',
    'analytics:read',
    'ai:query',
  ]),
  auditor: new Set<Permission>([
    'org:read',
    'team:read',
    'invitation:read',
    'project:read',
    'milestone:read',
    'task:read',
    'comment:read',
    'attachment:read',
    'workflow:read',
    'notification:read',
    'analytics:read',
    'audit:read',
    'ai:query',
  ]),
};

export function hasPermission(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

export function getPermissionsForRole(role: UserRole): Permission[] {
  return [...ROLE_PERMISSIONS[role]];
}
