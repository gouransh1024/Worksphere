-- Migration: 0002_ai_vector_schema.sql
-- Description: pgvector tenant- and role-scoped AI documents & chunks

BEGIN;

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE ai_documents (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             UUID         NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  source_type        VARCHAR(64)  NOT NULL CHECK (source_type IN ('task', 'comment', 'project', 'milestone', 'attachment_text', 'runbook')),
  source_id          UUID         NOT NULL,
  title              TEXT         NOT NULL,
  allowed_roles      TEXT[]       NOT NULL CHECK (cardinality(allowed_roles) > 0),
  content_hash       VARCHAR(64)  NOT NULL,
  embedding_version  VARCHAR(64)  NOT NULL,
  retention_until    TIMESTAMPTZ,
  deleted_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_ai_documents_org_source UNIQUE (org_id, source_type, source_id),
  CONSTRAINT uq_ai_documents_org_id UNIQUE (org_id, id)
);

CREATE INDEX idx_ai_documents_org_active
  ON ai_documents (org_id, source_type, source_id)
  WHERE deleted_at IS NULL;

CREATE INDEX idx_ai_documents_retention
  ON ai_documents (retention_until)
  WHERE retention_until IS NOT NULL AND deleted_at IS NULL;

CREATE TRIGGER trg_ai_documents_updated_at
  BEFORE UPDATE ON ai_documents
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE ai_chunks (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             UUID         NOT NULL,
  document_id        UUID         NOT NULL,
  chunk_index        INTEGER      NOT NULL CHECK (chunk_index >= 0),
  content            TEXT         NOT NULL,
  token_count        INTEGER      NOT NULL CHECK (token_count >= 0),
  metadata           JSONB        NOT NULL DEFAULT '{}'::jsonb,
  embedding          vector(384)  NOT NULL,
  embedding_version  VARCHAR(64)  NOT NULL,
  allowed_roles      TEXT[]       NOT NULL CHECK (cardinality(allowed_roles) > 0),
  retention_until    TIMESTAMPTZ,
  deleted_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_ai_chunks_document FOREIGN KEY (org_id, document_id)
    REFERENCES ai_documents(org_id, id) ON DELETE CASCADE,
  CONSTRAINT uq_ai_chunks_doc_index UNIQUE (document_id, chunk_index)
);

CREATE INDEX idx_ai_chunks_org_version_active
  ON ai_chunks (org_id, embedding_version)
  WHERE deleted_at IS NULL;

CREATE INDEX idx_ai_chunks_allowed_roles
  ON ai_chunks USING GIN (allowed_roles);

CREATE INDEX idx_ai_chunks_embedding_hnsw
  ON ai_chunks USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

COMMIT;
