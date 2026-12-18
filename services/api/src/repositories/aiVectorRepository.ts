import type { Pool, PoolClient } from 'pg';
import type { DbQueryable } from '../db/pool.js';
import type { AiSourceType, UserRole } from '../domain/roles.js';

export interface AiDocumentRecord {
  id: string;
  orgId: string;
  sourceType: AiSourceType;
  sourceId: string;
  title: string;
  allowedRoles: UserRole[];
  contentHash: string;
  embeddingVersion: string;
  retentionUntil: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertAiDocumentInput {
  orgId: string;
  sourceType: AiSourceType;
  sourceId: string;
  title: string;
  allowedRoles: UserRole[];
  contentHash: string;
  embeddingVersion: string;
  retentionUntil: Date | null;
  chunks: Array<{
    chunkIndex: number;
    content: string;
    tokenCount: number;
    metadata: Record<string, unknown>;
    embedding: number[];
  }>;
}

export interface VectorSearchParams {
  orgId: string;
  userRole: UserRole;
  queryEmbedding: number[];
  embeddingVersion: string;
  limit: number;
  sourceTypes?: readonly AiSourceType[];
  minScore?: number;
}

export interface VectorSearchHit {
  chunkId: string;
  documentId: string;
  sourceType: AiSourceType;
  sourceId: string;
  title: string;
  chunkIndex: number;
  content: string;
  tokenCount: number;
  metadata: Record<string, unknown>;
  allowedRoles: UserRole[];
  embeddingVersion: string;
  similarity: number;
}

interface AiDocumentRow {
  id: string;
  org_id: string;
  source_type: AiSourceType;
  source_id: string;
  title: string;
  allowed_roles: UserRole[];
  content_hash: string;
  embedding_version: string;
  retention_until: Date | null;
  deleted_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface VectorSearchRow {
  chunk_id: string;
  document_id: string;
  source_type: AiSourceType;
  source_id: string;
  title: string;
  chunk_index: number;
  content: string;
  token_count: number;
  metadata: Record<string, unknown>;
  allowed_roles: UserRole[];
  embedding_version: string;
  similarity: number;
}

export function formatPgVector(embedding: readonly number[]): string {
  return `[${embedding.join(',')}]`;
}

function mapDocumentRow(row: AiDocumentRow): AiDocumentRecord {
  return {
    id: row.id,
    orgId: row.org_id,
    sourceType: row.source_type,
    sourceId: row.source_id,
    title: row.title,
    allowedRoles: row.allowed_roles,
    contentHash: row.content_hash,
    embeddingVersion: row.embedding_version,
    retentionUntil: row.retention_until,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isPool(db: DbQueryable): db is Pool {
  return 'connect' in db && typeof (db as Pool).connect === 'function';
}

/**
 * Encapsulates all PostgreSQL + pgvector persistence and tenant/role-scoped retrieval queries.
 */
export class AiVectorRepository {
  constructor(private readonly db: DbQueryable) {}

  public async findDocumentBySource(
    orgId: string,
    sourceType: AiSourceType,
    sourceId: string,
  ): Promise<AiDocumentRecord | null> {
    const result = await this.db.query<AiDocumentRow>(
      `SELECT id, org_id, source_type, source_id, title, allowed_roles,
              content_hash, embedding_version, retention_until, deleted_at,
              created_at, updated_at
       FROM ai_documents
       WHERE org_id = $1 AND source_type = $2 AND source_id = $3`,
      [orgId, sourceType, sourceId],
    );

    const row = result.rows[0];
    return row ? mapDocumentRow(row) : null;
  }

  public async upsertDocumentAndReplaceChunks(
    input: UpsertAiDocumentInput,
  ): Promise<AiDocumentRecord> {
    const runWithClient = async (client: DbQueryable): Promise<AiDocumentRecord> => {
      const docResult = await client.query<AiDocumentRow>(
        `INSERT INTO ai_documents (
           org_id, source_type, source_id, title, allowed_roles,
           content_hash, embedding_version, retention_until, deleted_at
         )
         VALUES ($1, $2, $3, $4, $5::text[], $6, $7, $8, NULL)
         ON CONFLICT (org_id, source_type, source_id)
         DO UPDATE SET
           title = EXCLUDED.title,
           allowed_roles = EXCLUDED.allowed_roles,
           content_hash = EXCLUDED.content_hash,
           embedding_version = EXCLUDED.embedding_version,
           retention_until = EXCLUDED.retention_until,
           deleted_at = NULL,
           updated_at = NOW()
         RETURNING id, org_id, source_type, source_id, title, allowed_roles,
                   content_hash, embedding_version, retention_until, deleted_at,
                   created_at, updated_at`,
        [
          input.orgId,
          input.sourceType,
          input.sourceId,
          input.title,
          input.allowedRoles,
          input.contentHash,
          input.embeddingVersion,
          input.retentionUntil,
        ],
      );

      const docRow = docResult.rows[0];
      if (!docRow) {
        throw new Error('Failed to upsert ai_documents row');
      }

      await client.query(
        'DELETE FROM ai_chunks WHERE org_id = $1 AND document_id = $2',
        [input.orgId, docRow.id],
      );

      for (const chunk of input.chunks) {
        await client.query(
          `INSERT INTO ai_chunks (
             org_id, document_id, chunk_index, content, token_count,
             metadata, embedding, embedding_version, allowed_roles, retention_until, deleted_at
           )
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::vector, $8, $9::text[], $10, NULL)`,
          [
            input.orgId,
            docRow.id,
            chunk.chunkIndex,
            chunk.content,
            chunk.tokenCount,
            JSON.stringify(chunk.metadata),
            formatPgVector(chunk.embedding),
            input.embeddingVersion,
            input.allowedRoles,
            input.retentionUntil,
          ],
        );
      }

      return mapDocumentRow(docRow);
    };

    if (isPool(this.db)) {
      const client: PoolClient = await this.db.connect();
      try {
        await client.query('BEGIN');
        const doc = await runWithClient(client);
        await client.query('COMMIT');
        return doc;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }

    return runWithClient(this.db);
  }

  public async softDeleteBySource(
    orgId: string,
    sourceType: AiSourceType,
    sourceId: string,
  ): Promise<boolean> {
    const runWithClient = async (client: DbQueryable): Promise<boolean> => {
      const docResult = await client.query<{ id: string }>(
        `UPDATE ai_documents
         SET deleted_at = NOW(), updated_at = NOW()
         WHERE org_id = $1 AND source_type = $2 AND source_id = $3 AND deleted_at IS NULL
         RETURNING id`,
        [orgId, sourceType, sourceId],
      );

      const docRow = docResult.rows[0];
      if (!docRow) {
        return false;
      }

      await client.query(
        `UPDATE ai_chunks
         SET deleted_at = NOW()
         WHERE org_id = $1 AND document_id = $2 AND deleted_at IS NULL`,
        [orgId, docRow.id],
      );

      return true;
    };

    if (isPool(this.db)) {
      const client: PoolClient = await this.db.connect();
      try {
        await client.query('BEGIN');
        const deleted = await runWithClient(client);
        await client.query('COMMIT');
        return deleted;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }

    return runWithClient(this.db);
  }

  /**
   * Executes metadata-filtered cosine similarity search.
   * Security invariant: cross-tenant, unauthorized-role, soft-deleted, and retention-expired
   * chunks are excluded directly in PostgreSQL before ranking.
   */
  public async searchSimilarChunks(params: VectorSearchParams): Promise<VectorSearchHit[]> {
    const values: unknown[] = [
      formatPgVector(params.queryEmbedding),
      params.orgId,
      params.userRole,
      params.embeddingVersion,
    ];

    const clauses: string[] = [
      'c.org_id = $2',
      '$3 = ANY(c.allowed_roles)',
      '$3 = ANY(d.allowed_roles)',
      'c.deleted_at IS NULL',
      'd.deleted_at IS NULL',
      '(c.retention_until IS NULL OR c.retention_until > NOW())',
      '(d.retention_until IS NULL OR d.retention_until > NOW())',
      'c.embedding_version = $4',
    ];

    if (params.sourceTypes && params.sourceTypes.length > 0) {
      values.push(params.sourceTypes);
      clauses.push(`d.source_type = ANY($${values.length}::text[])`);
    }

    if (params.minScore !== undefined) {
      values.push(params.minScore);
      clauses.push(`(1 - (c.embedding <=> $1::vector)) >= $${values.length}`);
    }

    values.push(params.limit);
    const limitParam = `$${values.length}`;

    const sql = `
      SELECT
        c.id AS chunk_id,
        c.document_id,
        d.source_type,
        d.source_id,
        d.title,
        c.chunk_index,
        c.content,
        c.token_count,
        c.metadata,
        c.allowed_roles,
        c.embedding_version,
        (1 - (c.embedding <=> $1::vector))::float8 AS similarity
      FROM ai_chunks c
      INNER JOIN ai_documents d
        ON d.org_id = c.org_id AND d.id = c.document_id
      WHERE ${clauses.join('\n        AND ')}
      ORDER BY c.embedding <=> $1::vector ASC
      LIMIT ${limitParam}
    `;

    const result = await this.db.query<VectorSearchRow>(sql, values);
    return result.rows.map((row) => ({
      chunkId: row.chunk_id,
      documentId: row.document_id,
      sourceType: row.source_type,
      sourceId: row.source_id,
      title: row.title,
      chunkIndex: row.chunk_index,
      content: row.content,
      tokenCount: row.token_count,
      metadata: row.metadata,
      allowedRoles: row.allowed_roles,
      embeddingVersion: row.embedding_version,
      similarity: row.similarity,
    }));
  }
}
