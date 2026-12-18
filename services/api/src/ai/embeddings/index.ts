import type { AppConfig } from '../../config/env.js';
import {
  DeterministicMockEmbeddingProvider,
  type EmbeddingProvider,
  OpenAICompatibleEmbeddingProvider,
} from './provider.js';

export * from './provider.js';

/**
 * Instantiates the configured embedding provider based on environment flags.
 */
export function createEmbeddingProvider(config: AppConfig): EmbeddingProvider {
  if (config.AI_PROVIDER === 'mock') {
    return new DeterministicMockEmbeddingProvider({
      version: config.AI_EMBEDDING_VERSION,
      dimensions: config.AI_EMBEDDING_DIMENSIONS,
    });
  }

  return new OpenAICompatibleEmbeddingProvider({
    providerName: config.AI_PROVIDER,
    baseUrl: config.OPENAI_BASE_URL,
    apiKey: config.OPENAI_API_KEY,
    model: config.AI_EMBEDDING_MODEL,
    dimensions: config.AI_EMBEDDING_DIMENSIONS,
    version: config.AI_EMBEDDING_VERSION,
    timeoutMs: config.AI_REQUEST_TIMEOUT_MS,
  });
}
