-- Migration: 0001_core_schema.sql
-- Description: Core multi-tenant relational schema for WorkSphere (PostgreSQL 16)

BEGIN;

-- Note: gen_random_uuid() is built into PostgreSQL 13+ core (no pgcrypto extension required).

-- ---------------------------------------------------------------------------
-- Trigger Functions
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION prevent_immutable_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Table % is immutable; % operations are prohibited', TG_TABLE_NAME, TG_OP
    USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- 1. Organisations & Users
-- ---------------------------------------------------------------------------
CREATE TABLE organisations (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        VARCHAR(160) NOT NULL,
  slug        VARCHAR(100) NOT NULL UNIQUE,
  plan        VARCHAR(32)  NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'enterprise')),
  settings    JSONB        NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  deleted_at  TIMESTAMPTZ
);

CREATE TRIGGER trg_organisations_updated_at
  BEFORE UPDATE ON organisations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE users (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email              VARCHAR(320) NOT NULL,
  password_hash      TEXT         NOT NULL,
  full_name          VARCHAR(160) NOT NULL,
  is_platform_admin  BOOLEAN      NOT NULL DEFAULT FALSE,
  is_active          BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX uq_users_email_lower ON users (LOWER(email));

CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. Memberships & Refresh Tokens
-- ---------------------------------------------------------------------------
CREATE TABLE memberships (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      UUID        NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        VARCHAR(32) NOT NULL CHECK (role IN ('platform_admin', 'org_owner', 'project_manager', 'team_member', 'auditor')),
  status      VARCHAR(32) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'removed')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_memberships_org_user UNIQUE (org_id, user_id),
  CONSTRAINT uq_memberships_org_id UNIQUE (org_id, id)
);

CREATE INDEX idx_memberships_user_id ON memberships (user_id);
CREATE INDEX idx_memberships_org_role ON memberships (org_id, role, status);

CREATE TRIGGER trg_memberships_updated_at
  BEFORE UPDATE ON memberships
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE refresh_tokens (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id               UUID         NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  token_hash           VARCHAR(128) NOT NULL UNIQUE,
  family_id            UUID         NOT NULL,
  expires_at           TIMESTAMPTZ  NOT NULL,
  revoked_at           TIMESTAMPTZ,
  revoked_reason       VARCHAR(120),
  replaced_by_token_id UUID         REFERENCES refresh_tokens(id),
  user_agent           TEXT,
  ip_address           INET,
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_refresh_tokens_user_org ON refresh_tokens (user_id, org_id) WHERE revoked_at IS NULL;
CREATE INDEX idx_refresh_tokens_family ON refresh_tokens (family_id);

-- ---------------------------------------------------------------------------
-- 3. User Invitations
-- ---------------------------------------------------------------------------
CREATE TABLE invitations (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              UUID         NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  email               VARCHAR(320) NOT NULL,
  role                VARCHAR(32)  NOT NULL CHECK (role IN ('org_owner', 'project_manager', 'team_member', 'auditor')),
  token_hash          VARCHAR(128) NOT NULL UNIQUE,
  invited_by_user_id  UUID         NOT NULL,
  status              VARCHAR(32)  NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  expires_at          TIMESTAMPTZ  NOT NULL,
  accepted_at         TIMESTAMPTZ,
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_invitations_inviter FOREIGN KEY (org_id, invited_by_user_id)
    REFERENCES memberships(org_id, user_id) ON DELETE RESTRICT
);

CREATE INDEX idx_invitations_org_email_status ON invitations (org_id, LOWER(email), status);

-- ---------------------------------------------------------------------------
-- 4. Teams & Team Members
-- ---------------------------------------------------------------------------
CREATE TABLE teams (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              UUID         NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  name                VARCHAR(120) NOT NULL,
  description         TEXT         NOT NULL DEFAULT '',
  created_by_user_id  UUID         NOT NULL,
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_teams_org_name UNIQUE (org_id, name),
  CONSTRAINT uq_teams_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_teams_creator FOREIGN KEY (org_id, created_by_user_id)
    REFERENCES memberships(org_id, user_id) ON DELETE RESTRICT
);

CREATE TRIGGER trg_teams_updated_at
  BEFORE UPDATE ON teams
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE team_members (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      UUID        NOT NULL,
  team_id     UUID        NOT NULL,
  user_id     UUID        NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_team_members_team_user UNIQUE (team_id, user_id),
  CONSTRAINT fk_team_members_team FOREIGN KEY (org_id, team_id)
    REFERENCES teams(org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_team_members_membership FOREIGN KEY (org_id, user_id)
    REFERENCES memberships(org_id, user_id) ON DELETE CASCADE
);

CREATE INDEX idx_team_members_org_user ON team_members (org_id, user_id);

-- ---------------------------------------------------------------------------
-- 5. Projects & Milestones
-- ---------------------------------------------------------------------------
CREATE TABLE projects (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       UUID         NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  team_id      UUID,
  key          VARCHAR(24)  NOT NULL,
  name         VARCHAR(180) NOT NULL,
  description  TEXT         NOT NULL DEFAULT '',
  status       VARCHAR(32)  NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'on_hold', 'completed', 'archived')),
  owner_id     UUID         NOT NULL,
  start_date   DATE,
  due_date     DATE,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  deleted_at   TIMESTAMPTZ,
  CONSTRAINT uq_projects_org_key UNIQUE (org_id, key),
  CONSTRAINT uq_projects_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_projects_team FOREIGN KEY (org_id, team_id)
    REFERENCES teams(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_projects_owner FOREIGN KEY (org_id, owner_id)
    REFERENCES memberships(org_id, user_id) ON DELETE RESTRICT
);

CREATE INDEX idx_projects_org_status ON projects (org_id, status) WHERE deleted_at IS NULL;

CREATE TRIGGER trg_projects_updated_at
  BEFORE UPDATE ON projects
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE milestones (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        UUID         NOT NULL,
  project_id    UUID         NOT NULL,
  title         VARCHAR(200) NOT NULL,
  description   TEXT         NOT NULL DEFAULT '',
  status        VARCHAR(32)  NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'in_progress', 'completed', 'missed')),
  due_date      DATE,
  completed_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_milestones_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_milestones_project FOREIGN KEY (org_id, project_id)
    REFERENCES projects(org_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_milestones_org_project ON milestones (org_id, project_id, status);

CREATE TRIGGER trg_milestones_updated_at
  BEFORE UPDATE ON milestones
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 6. Tasks & Subtasks (with Optimistic Concurrency Control version column)
-- ---------------------------------------------------------------------------
CREATE TABLE tasks (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           UUID         NOT NULL,
  project_id       UUID         NOT NULL,
  milestone_id     UUID,
  title            VARCHAR(260) NOT NULL,
  description      TEXT         NOT NULL DEFAULT '',
  status           VARCHAR(32)  NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'in_review', 'blocked', 'done')),
  priority         VARCHAR(32)  NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  assignee_id      UUID,
  reporter_id      UUID         NOT NULL,
  due_date         TIMESTAMPTZ,
  estimated_hours  NUMERIC(8,2) CHECK (estimated_hours IS NULL OR estimated_hours >= 0),
  version          INTEGER      NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  deleted_at       TIMESTAMPTZ,
  CONSTRAINT uq_tasks_org_id UNIQUE (org_id, id),
  CONSTRAINT fk_tasks_project FOREIGN KEY (org_id, project_id)
    REFERENCES projects(org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_tasks_milestone FOREIGN KEY (org_id, milestone_id)
    REFERENCES milestones(org_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_tasks_assignee FOREIGN KEY (org_id, assignee_id)
    REFERENCES memberships(org_id, user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_tasks_reporter FOREIGN KEY (org_id, reporter_id)
    REFERENCES memberships(org_id, user_id) ON DELETE RESTRICT
);

CREATE INDEX idx_tasks_org_project_status ON tasks (org_id, project_id, status) WHERE deleted_at IS NULL;
CREATE INDEX idx_tasks_org_assignee_status ON tasks (org_id, assignee_id, status) WHERE deleted_at IS NULL;
CREATE INDEX idx_tasks_org_updated_desc ON tasks (org_id, updated_at DESC) WHERE deleted_at IS NULL;

CREATE TRIGGER trg_tasks_updated_at
  BEFORE UPDATE ON tasks
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE subtasks (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        UUID         NOT NULL,
  task_id       UUID         NOT NULL,
  title         VARCHAR(240) NOT NULL,
  is_completed  BOOLEAN      NOT NULL DEFAULT FALSE,
  assignee_id   UUID,
  position      INTEGER      NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_subtasks_task FOREIGN KEY (org_id, task_id)
    REFERENCES tasks(org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_subtasks_assignee FOREIGN KEY (org_id, assignee_id)
    REFERENCES memberships(org_id, user_id) ON DELETE RESTRICT
);

CREATE INDEX idx_subtasks_org_task_pos ON subtasks (org_id, task_id, position);

CREATE TRIGGER trg_subtasks_updated_at
  BEFORE UPDATE ON subtasks
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- 7. Comments & Attachments
-- ---------------------------------------------------------------------------
CREATE TABLE comments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      UUID        NOT NULL,
  task_id     UUID        NOT NULL,
  author_id   UUID        NOT NULL,
  body        TEXT        NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at  TIMESTAMPTZ,
  CONSTRAINT fk_comments_task FOREIGN KEY (org_id, task_id)
    REFERENCES tasks(org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_comments_author FOREIGN KEY (org_id, author_id)
    REFERENCES memberships(org_id, user_id) ON DELETE RESTRICT
);

CREATE INDEX idx_comments_org_task_created ON comments (org_id, task_id, created_at ASC) WHERE deleted_at IS NULL;

CREATE TRIGGER trg_comments_updated_at
  BEFORE UPDATE ON comments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE attachments (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           UUID         NOT NULL,
  task_id          UUID         NOT NULL,
  uploaded_by_id   UUID         NOT NULL,
  file_name        VARCHAR(255) NOT NULL,
  mime_type        VARCHAR(128) NOT NULL,
  size_bytes       BIGINT       NOT NULL CHECK (size_bytes >= 0),
  storage_key      TEXT         NOT NULL UNIQUE,
  checksum_sha256  VARCHAR(64)  NOT NULL,
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  deleted_at       TIMESTAMPTZ,
  CONSTRAINT fk_attachments_task FOREIGN KEY (org_id, task_id)
    REFERENCES tasks(org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_attachments_uploader FOREIGN KEY (org_id, uploaded_by_id)
    REFERENCES memberships(org_id, user_id) ON DELETE RESTRICT
);

CREATE INDEX idx_attachments_org_task ON attachments (org_id, task_id) WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- 8. Workflow Rules & Notifications
-- ---------------------------------------------------------------------------
CREATE TABLE workflow_rules (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          UUID         NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  project_id      UUID,
  name            VARCHAR(160) NOT NULL,
  is_active       BOOLEAN      NOT NULL DEFAULT TRUE,
  trigger_event   VARCHAR(80)  NOT NULL,
  condition_json  JSONB        NOT NULL DEFAULT '{}'::jsonb,
  action_json     JSONB        NOT NULL DEFAULT '{}'::jsonb,
  created_by_id   UUID         NOT NULL,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_workflow_rules_project FOREIGN KEY (org_id, project_id)
    REFERENCES projects(org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_workflow_rules_creator FOREIGN KEY (org_id, created_by_id)
    REFERENCES memberships(org_id, user_id) ON DELETE RESTRICT
);

CREATE INDEX idx_workflow_rules_org_trigger ON workflow_rules (org_id, trigger_event, is_active);

CREATE TRIGGER trg_workflow_rules_updated_at
  BEFORE UPDATE ON workflow_rules
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE notifications (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           UUID         NOT NULL,
  recipient_id     UUID         NOT NULL,
  type             VARCHAR(64)  NOT NULL,
  title            VARCHAR(200) NOT NULL,
  body             TEXT         NOT NULL,
  entity_type      VARCHAR(64)  NOT NULL,
  entity_id        UUID         NOT NULL,
  idempotency_key  VARCHAR(255) NOT NULL UNIQUE,
  read_at          TIMESTAMPTZ,
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_notifications_recipient FOREIGN KEY (org_id, recipient_id)
    REFERENCES memberships(org_id, user_id) ON DELETE CASCADE
);

CREATE INDEX idx_notifications_org_recipient_unread ON notifications (org_id, recipient_id, created_at DESC)
  WHERE read_at IS NULL;

-- ---------------------------------------------------------------------------
-- 9. Immutable Activity Timeline & Compliance Audit Logs
-- ---------------------------------------------------------------------------
CREATE TABLE activity_timeline (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      UUID        NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  project_id  UUID,
  task_id     UUID,
  actor_id    UUID        REFERENCES users(id) ON DELETE SET NULL,
  event_type  VARCHAR(80) NOT NULL,
  payload     JSONB       NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_activity_project FOREIGN KEY (org_id, project_id)
    REFERENCES projects(org_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_activity_task FOREIGN KEY (org_id, task_id)
    REFERENCES tasks(org_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_activity_org_task_created ON activity_timeline (org_id, task_id, created_at DESC);
CREATE INDEX idx_activity_org_project_created ON activity_timeline (org_id, project_id, created_at DESC);

CREATE TRIGGER trg_activity_timeline_immutable
  BEFORE UPDATE OR DELETE ON activity_timeline
  FOR EACH ROW EXECUTE FUNCTION prevent_immutable_mutation();

CREATE TABLE audit_logs (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id               UUID         NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  actor_id             UUID         REFERENCES users(id) ON DELETE SET NULL,
  actor_role           VARCHAR(32)  NOT NULL,
  action               VARCHAR(100) NOT NULL,
  resource_type        VARCHAR(64)  NOT NULL,
  resource_id          UUID,
  request_id           VARCHAR(128) NOT NULL,
  ip_address           INET,
  metadata             JSONB        NOT NULL DEFAULT '{}'::jsonb,
  proposed_by_agent    BOOLEAN      NOT NULL DEFAULT FALSE,
  approved_by_user_id  UUID         REFERENCES users(id) ON DELETE SET NULL,
  approved_at          TIMESTAMPTZ,
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_audit_logs_org_created ON audit_logs (org_id, created_at DESC);
CREATE INDEX idx_audit_logs_org_resource ON audit_logs (org_id, resource_type, resource_id);
CREATE INDEX idx_audit_logs_request_id ON audit_logs (request_id);

CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_immutable_mutation();

COMMIT;
