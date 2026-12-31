import { z } from 'zod';
import type { EmbeddingProvider } from '../ai/embeddings/provider.js';
import { aiSourceTypeSchema, userRoleSchema } from '../domain/roles.js';
import type { AiVectorRepository, VectorSearchHit } from '../repositories/aiVectorRepository.js';

const searchQuerySchema = z.object({
  orgId: z.string().uuid(),
  userRole: userRoleSchema,
  query: z.string().trim().min(1).max(2000),
  limit: z.number().int().min(1).max(50).default(5),
  sourceTypes: z.array(aiSourceTypeSchema).optional(),
  minScore: z.number().min(-1).max(1).optional(),
});

export type VectorQueryInput = z.input<typeof searchQuerySchema>;

export interface RetrievalResult {
  enabled: boolean;
  degradedReason?: string;
  hits: VectorSearchHit[];
}

/**
 * Executes tenant- and role-scoped vector retrieval with graceful degradation
 * when AI features are disabled.
 */
export class AiRetrievalService {
  constructor(
    private readonly repository: AiVectorRepository,
    private readonly embeddingProvider: EmbeddingProvider,
    private readonly aiEnabled: boolean = true,
  ) {}

  public async search(rawInput: VectorQueryInput): Promise<RetrievalResult> {
    const input = searchQuerySchema.parse(rawInput);

    if (!this.aiEnabled) {
      return {
        enabled: false,
        degradedReason: 'AI_DISABLED',
        hits: [],
      };
    }

    const [queryEmbedding] = await this.embeddingProvider.embed([input.query]);
    if (!queryEmbedding) {
      throw new Error('Embedding provider returned no query vector');
    }

    const rawHits = await this.repository.searchSimilarChunks({
      orgId: input.orgId,
      userRole: input.userRole,
      queryEmbedding,
      embeddingVersion: this.embeddingProvider.version,
      limit: Math.min(50, input.limit * 3),
      ...(input.sourceTypes !== undefined ? { sourceTypes: input.sourceTypes } : {}),
      ...(input.minScore !== undefined ? { minScore: input.minScore } : {}),
    });

    // Deduplicate by sourceId, keeping the highest-similarity chunk per document.
    const seenSources = new Set<string>();
    const hits: VectorSearchHit[] = [];
    for (const hit of rawHits) {
      if (seenSources.has(hit.sourceId)) continue;
      seenSources.add(hit.sourceId);
      hits.push(hit);
      if (hits.length >= input.limit) break;
    }

    return {
      enabled: true,
      hits,
    };
  }
}
