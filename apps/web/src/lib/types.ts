export type UserRole =
  | 'platform_admin'
  | 'org_owner'
  | 'project_manager'
  | 'team_member'
  | 'auditor';

export interface AuthUser {
  userId: string;
  orgId: string;
  role: UserRole;
  email: string;
  fullName: string;
}

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
  user: AuthUser;
}

export interface ProjectItem {
  id: string;
  org_id: string;
  key: string;
  name: string;
  description: string;
  status: string;
  created_at: string;
}

export interface TaskItem {
  id: string;
  org_id: string;
  project_id: string;
  milestone_id: string | null;
  title: string;
  description: string;
  status: 'todo' | 'in_progress' | 'in_review' | 'blocked' | 'done';
  priority: 'low' | 'medium' | 'high' | 'urgent';
  assignee_id: string | null;
  reporter_id: string;
  version: number;
  updated_at: string;
}

export interface NotificationItem {
  id: string;
  title: string;
  body: string;
  type: string;
  read_at: string | null;
  created_at: string;
}

export interface AuditLogItem {
  id: string;
  actor_role: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  request_id: string;
  proposed_by_agent: boolean;
  approved_by_user_id: string | null;
  approved_at: string | null;
  created_at: string;
}

export interface AiProposalItem {
  id: string;
  action_type: string;
  target_resource_id: string;
  payload_json: {
    status?: string;
    reason?: string;
    expectedVersion?: number;
  };
  status: 'pending' | 'approved' | 'rejected' | 'executed' | 'compensated';
  created_at: string;
}

export interface AiCitation {
  sourceType: string;
  sourceId: string;
  title: string;
  similarity: number;
}

export interface AiQueryResponse {
  enabled: boolean;
  degradedReason?: string;
  messageId?: string;
  answer: string;
  citations: AiCitation[];
  confidence: number;
  model?: string;
  promptVersion?: string;
  advisoryNotice: string;
}
