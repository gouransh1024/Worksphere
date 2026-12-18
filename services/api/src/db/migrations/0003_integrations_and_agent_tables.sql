-- Migration: 0003_integrations_and_agent_tables.sql
-- Description: AI feedback, HITL proposals, agent checkpoints, webhook deduplication, and DLQ records

BEGIN;

CREATE TABLE ai_feedback (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           UUID        NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  user_id          UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id  VARCHAR(128) NOT NULL,
  message_id       VARCHAR(128) NOT NULL,
  rating           VARCHAR(16) NOT NULL CHECK (rating IN ('up', 'down')),
  correction_text  TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_ai_feedback_org_created ON ai_feedback (org_id, created_at DESC);

CREATE TABLE ai_action_proposals (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                UUID         NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  requested_by_user_id  UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_thread_id       VARCHAR(128) NOT NULL,
  action_type           VARCHAR(80)  NOT NULL,
  target_resource_type  VARCHAR(64)  NOT NULL,
  target_resource_id    UUID         NOT NULL,
  payload_json          JSONB        NOT NULL,
  previous_state_json   JSONB,
  idempotency_key       VARCHAR(255) NOT NULL UNIQUE,
  status                VARCHAR(32)  NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'executed', 'compensated')),
  approved_by_user_id   UUID         REFERENCES users(id) ON DELETE SET NULL,
  approved_at           TIMESTAMPTZ,
  executed_at           TIMESTAMPTZ,
  created_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_ai_proposals_org_status ON ai_action_proposals (org_id, status, created_at DESC);

CREATE TABLE agent_checkpoints (
  thread_id      VARCHAR(128) NOT NULL,
  checkpoint_ns  VARCHAR(64)  NOT NULL DEFAULT 'default',
  org_id         UUID         NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  user_id        UUID         NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state_json     JSONB        NOT NULL,
  step_count     INTEGER      NOT NULL DEFAULT 0 CHECK (step_count >= 0),
  status         VARCHAR(32)  NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'awaiting_approval', 'completed', 'failed', 'escalated')),
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  PRIMARY KEY (thread_id, checkpoint_ns)
);

CREATE INDEX idx_agent_checkpoints_org_status ON agent_checkpoints (org_id, status, updated_at DESC);

CREATE TRIGGER trg_agent_checkpoints_updated_at
  BEFORE UPDATE ON agent_checkpoints
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE webhook_endpoints (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       UUID         NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  url          TEXT         NOT NULL,
  secret       VARCHAR(255) NOT NULL,
  events       TEXT[]       NOT NULL CHECK (cardinality(events) > 0),
  is_active    BOOLEAN      NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_webhook_endpoints_org_active ON webhook_endpoints (org_id, is_active);

CREATE TRIGGER trg_webhook_endpoints_updated_at
  BEFORE UPDATE ON webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE webhook_events (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             UUID         NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  provider           VARCHAR(64)  NOT NULL,
  external_event_id  VARCHAR(255) NOT NULL,
  event_type         VARCHAR(120) NOT NULL,
  payload_hash       VARCHAR(64)  NOT NULL,
  status             VARCHAR(32)  NOT NULL DEFAULT 'processed' CHECK (status IN ('processed', 'ignored', 'failed')),
  processed_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_webhook_events_provider_ext UNIQUE (provider, external_event_id)
);

CREATE INDEX idx_webhook_events_org_created ON webhook_events (org_id, created_at DESC);

CREATE TABLE job_dead_letters (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           UUID,
  queue_name       VARCHAR(120) NOT NULL,
  job_id           VARCHAR(120) NOT NULL,
  idempotency_key  VARCHAR(255),
  payload_json     JSONB        NOT NULL,
  error_message    TEXT         NOT NULL,
  attempts_made    INTEGER      NOT NULL DEFAULT 1,
  failed_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_job_dlq_queue_failed ON job_dead_letters (queue_name, failed_at DESC);

COMMIT;
