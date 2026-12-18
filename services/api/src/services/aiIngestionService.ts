import { z } from 'zod';
import { chunkText, computeContentHash, normalizeText } from '../ai/chunking/chunker.js';
import type { EmbeddingProvider } from '../ai/embeddings/provider.js';
import { aiSourceTypeSchema, type AiSourceType, userRoleSchema, type UserRole } from '../domain/roles.js';
import type { AiDocumentRecord, AiVectorRepository } from '../repositories/aiVectorRepository.js';

const ingestDocumentInputSchema = z.object({
  orgId: z.string().uuid(),
  sourceType: aiSourceTypeSchema,
  sourceId: z.string().uuid(),
  title: z.string().min(1).max(400),
  content: z.string().min(1).max(200000),
  allowedRoles: z.array(userRoleSchema).min(1),
  metadata: z.record(z.unknown()).optional(),
  retentionUntil: z.date().nullable().optional(),
  maxChunkTokens: z.number().int().min(10).max(1000).optional(),
  overlapTokens: z.number().int().min(0).max(200).optional(),
});

export type IngestDocumentInput = z.input<typeof ingestDocumentInputSchema>;

export interface IngestDocumentResult {
  status: 'indexed' | 'reindexed' | 'skipped_unchanged';
  document: AiDocumentRecord;
  chunkCount: number;
}

export interface AiIngestionOptions {
  defaultRetentionDays: number;
}

/**
 * Orchestrates normalization, content-hash deduplication, chunking, embedding generation,
 * and atomic re-indexing for WorkSphere AI knowledge records.
 */
export class AiIngestionService {
  constructor(
    private readonly repository: AiVectorRepository,
    private readonly embeddingProvider: EmbeddingProvider,
    private readonly options: AiIngestionOptions = { defaultRetentionDays: 365 },
  ) {}

  public async ingestDocument(rawInput: IngestDocumentInput): Promise<IngestDocumentResult> {
    const input = ingestDocumentInputSchema.parse(rawInput);
    const uniqueRoles: UserRole[] = [...new Set(input.allowedRoles)];
    const normalizedTitle = normalizeText(input.title);
    const normalizedContent = normalizeText(input.content);

    if (normalizedContent.length === 0) {
      throw new Error('Document content cannot be empty after normalization');
    }

    const contentHash = computeContentHash({
      title: normalizedTitle,
      content: normalizedContent,
      allowedRoles: uniqueRoles,
      embeddingVersion: this.embeddingProvider.version,
    });

    const existing = await this.repository.findDocumentBySource(
      input.orgId,
      input.sourceType,
      input.sourceId,
    );

    if (
      existing &&
      existing.deletedAt === null &&
      existing.contentHash === contentHash &&
      existing.embeddingVersion === this.embeddingProvider.version
    ) {
      return {
        status: 'skipped_unchanged',
        document: existing,
        chunkCount: 0,
      };
    }

    const combinedText = `${normalizedTitle}\n\n${normalizedContent}`;
    const chunks = chunkText(combinedText, {
      ...(input.maxChunkTokens !== undefined ? { maxTokens: input.maxChunkTokens } : {}),
      ...(input.overlapTokens !== undefined ? { overlapTokens: input.overlapTokens } : {}),
    });

    if (chunks.length === 0) {
      throw new Error('Chunker produced zero chunks for non-empty document');
    }

    const embeddings = await this.embeddingProvider.embed(chunks.map((c) => c.content));
    const retentionUntil =
      input.retentionUntil !== undefined
        ? input.retentionUntil
        : new Date(Date.now() + this.options.defaultRetentionDays * 86_400_000);

    const document = await this.repository.upsertDocumentAndReplaceChunks({
      orgId: input.orgId,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      title: normalizedTitle,
      allowedRoles: uniqueRoles,
      contentHash,
      embeddingVersion: this.embeddingProvider.version,
      retentionUntil,
      chunks: chunks.map((chunk, idx) => {
        const embedding = embeddings[idx];
        if (!embedding) {
          throw new Error(`Missing embedding vector at chunk index ${idx}`);
        }
        return {
          chunkIndex: chunk.chunkIndex,
          content: chunk.content,
          tokenCount: chunk.tokenCount,
          metadata: {
            ...(input.metadata ?? {}),
            sourceType: input.sourceType,
            sourceId: input.sourceId,
          },
          embedding,
        };
      }),
    });

    return {
      status: existing ? 'reindexed' : 'indexed',
      document,
      chunkCount: chunks.length,
    };
  }

  public async removeDocument(
    orgId: string,
    sourceType: AiSourceType,
    sourceId: string,
  ): Promise<boolean> {
    const validOrgId = z.string().uuid().parse(orgId);
    const validSourceType = aiSourceTypeSchema.parse(sourceType);
    const validSourceId = z.string().uuid().parse(sourceId);
    return this.repository.softDeleteBySource(validOrgId, validSourceType, validSourceId);
  }
}
