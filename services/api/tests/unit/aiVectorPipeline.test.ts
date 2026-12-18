import type { QueryResult, QueryResultRow } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { DeterministicMockEmbeddingProvider } from '../../src/ai/embeddings/provider.js';
import type { DbQueryable } from '../../src/db/pool.js';
import { AiVectorRepository } from '../../src/repositories/aiVectorRepository.js';
import { AiIngestionService } from '../../src/services/aiIngestionService.js';
import { AiRetrievalService } from '../../src/services/aiRetrievalService.js';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const TASK_1 = '66666666-6666-4666-8666-666666666661';

interface RecordedQuery {
  text: string;
  values: readonly unknown[];
}

class CapturingDb implements DbQueryable {
  public readonly queries: RecordedQuery[] = [];
  private existingDoc: Record<string, unknown> | null = null;

  public setExistingDoc(doc: Record<string, unknown> | null): void {
    this.existingDoc = doc;
  }

  public async query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values: readonly unknown[] = [],
  ): Promise<QueryResult<T>> {
    this.queries.push({ text, values });

    if (text.includes('FROM ai_documents') && text.includes('WHERE org_id = $1')) {
      return {
        rows: (this.existingDoc ? [this.existingDoc] : []) as T[],
        command: 'SELECT',
        rowCount: this.existingDoc ? 1 : 0,
        oid: 0,
        fields: [],
      };
    }

    if (text.includes('INSERT INTO ai_documents')) {
      const now = new Date();
      const row = {
        id: '99999999-9999-4999-8999-999999999999',
        org_id: values[0],
        source_type: values[1],
        source_id: values[2],
        title: values[3],
        allowed_roles: values[4],
        content_hash: values[5],
        embedding_version: values[6],
        retention_until: values[7],
        deleted_at: null,
        created_at: now,
        updated_at: now,
      };
      this.existingDoc = row;
      return {
        rows: [row as unknown as T],
        command: 'INSERT',
        rowCount: 1,
        oid: 0,
        fields: [],
      };
    }

    if (text.includes('UPDATE ai_documents')) {
      return {
        rows: (this.existingDoc ? [{ id: this.existingDoc.id }] : []) as unknown as T[],
        command: 'UPDATE',
        rowCount: this.existingDoc ? 1 : 0,
        oid: 0,
        fields: [],
      };
    }

    return {
      rows: [],
      command: 'SELECT',
      rowCount: 0,
      oid: 0,
      fields: [],
    };
  }
}

describe('AiIngestionService & AiRetrievalService', () => {
  it('indexes a new document and skips unchanged re-ingestion', async () => {
    const db = new CapturingDb();
    const repo = new AiVectorRepository(db);
    const embeddings = new DeterministicMockEmbeddingProvider({ dimensions: 384 });
    const ingestion = new AiIngestionService(repo, embeddings);

    const first = await ingestion.ingestDocument({
      orgId: ORG_A,
      sourceType: 'task',
      sourceId: TASK_1,
      title: 'Implement JWT rotation',
      content: 'Rotate refresh tokens and detect reuse.',
      allowedRoles: ['org_owner', 'project_manager'],
    });

    expect(first.status).toBe('indexed');
    expect(first.chunkCount).toBe(1);

    const second = await ingestion.ingestDocument({
      orgId: ORG_A,
      sourceType: 'task',
      sourceId: TASK_1,
      title: 'Implement JWT rotation',
      content: 'Rotate refresh tokens and detect reuse.',
      allowedRoles: ['project_manager', 'org_owner'],
    });

    expect(second.status).toBe('skipped_unchanged');
    expect(second.chunkCount).toBe(0);

    const third = await ingestion.ingestDocument({
      orgId: ORG_A,
      sourceType: 'task',
      sourceId: TASK_1,
      title: 'Implement JWT rotation',
      content: 'Rotate refresh tokens, detect reuse, and revoke token family.',
      allowedRoles: ['org_owner', 'project_manager'],
    });

    expect(third.status).toBe('reindexed');
    expect(third.chunkCount).toBe(1);
    expect(db.queries.some((q) => q.text.includes('DELETE FROM ai_chunks'))).toBe(true);
  });

  it('rejects invalid input at schema boundary', async () => {
    const db = new CapturingDb();
    const repo = new AiVectorRepository(db);
    const embeddings = new DeterministicMockEmbeddingProvider();
    const ingestion = new AiIngestionService(repo, embeddings);
    const retrieval = new AiRetrievalService(repo, embeddings, true);

    await expect(
      ingestion.ingestDocument({
        orgId: 'not-a-uuid',
        sourceType: 'task',
        sourceId: TASK_1,
        title: 'Bad',
        content: 'Bad',
        allowedRoles: ['team_member'],
      }),
    ).rejects.toThrow();

    await expect(
      retrieval.search({
        orgId: ORG_A,
        userRole: 'team_member',
        query: '   ',
        limit: 5,
      }),
    ).rejects.toThrow();
  });

  it('enforces tenant, role, deleted_at, retention, and version predicates in SQL search', async () => {
    const db = new CapturingDb();
    const repo = new AiVectorRepository(db);
    const embeddings = new DeterministicMockEmbeddingProvider();
    const retrieval = new AiRetrievalService(repo, embeddings, true);

    await retrieval.search({
      orgId: ORG_A,
      userRole: 'team_member',
      query: 'JWT refresh token rotation',
      limit: 5,
      sourceTypes: ['task'],
    });

    const searchQuery = db.queries.find((q) => q.text.includes('FROM ai_chunks c'));
    expect(searchQuery).toBeDefined();
    expect(searchQuery?.text).toContain('c.org_id = $2');
    expect(searchQuery?.text).toContain('$3 = ANY(c.allowed_roles)');
    expect(searchQuery?.text).toContain('$3 = ANY(d.allowed_roles)');
    expect(searchQuery?.text).toContain('c.deleted_at IS NULL');
    expect(searchQuery?.text).toContain('d.deleted_at IS NULL');
    expect(searchQuery?.text).toContain('c.retention_until IS NULL OR c.retention_until > NOW()');
    expect(searchQuery?.text).toContain('c.embedding_version = $4');
    expect(searchQuery?.values[1]).toBe(ORG_A);
    expect(searchQuery?.values[2]).toBe('team_member');
    expect(searchQuery?.values[3]).toBe('mock-v1-384');
  });

  it('degrades gracefully when AI_ENABLED is false without calling embeddings or DB', async () => {
    const db = new CapturingDb();
    const repo = new AiVectorRepository(db);
    const embeddings = new DeterministicMockEmbeddingProvider();
    const embedSpy = vi.spyOn(embeddings, 'embed');
    const retrieval = new AiRetrievalService(repo, embeddings, false);

    const result = await retrieval.search({
      orgId: ORG_A,
      userRole: 'team_member',
      query: 'Any query',
      limit: 5,
    });

    expect(result).toEqual({
      enabled: false,
      degradedReason: 'AI_DISABLED',
      hits: [],
    });
    expect(embedSpy).not.toHaveBeenCalled();
    expect(db.queries).toHaveLength(0);
  });

  it('propagates embedding provider failure cleanly during search', async () => {
    const db = new CapturingDb();
    const repo = new AiVectorRepository(db);
    const embeddings = new DeterministicMockEmbeddingProvider();
    vi.spyOn(embeddings, 'embed').mockRejectedValueOnce(new Error('Provider timeout'));
    const retrieval = new AiRetrievalService(repo, embeddings, true);

    await expect(
      retrieval.search({
        orgId: ORG_A,
        userRole: 'org_owner',
        query: 'Find blocked tasks',
        limit: 5,
      }),
    ).rejects.toThrow('Provider timeout');
  });
});
