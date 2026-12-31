import { createHash } from 'node:crypto';

export interface EmbeddingProvider {
  readonly name: string;
  readonly version: string;
  readonly dimensions: number;
  embed(texts: readonly string[]): Promise<number[][]>;
}

function l2Normalize(vec: Float64Array): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const val = vec[i] ?? 0;
    sumSq += val * val;
  }
  if (sumSq === 0) {
    const fallback = new Array<number>(vec.length).fill(0);
    if (fallback.length > 0) {
      fallback[0] = 1;
    }
    return fallback;
  }
  const norm = Math.sqrt(sumSq);
  const result = new Array<number>(vec.length);
  for (let i = 0; i < vec.length; i += 1) {
    result[i] = Number(((vec[i] ?? 0) / norm).toFixed(6));
  }
  return result;
}

function simpleStem(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith('ies') && token.length > 4) return `${token.slice(0, -3)}y`;
  if (token.endsWith('ing') && token.length > 5) return token.slice(0, -3);
  if (token.endsWith('ed') && token.length > 4) return token.slice(0, -2);
  if (token.endsWith('es') && token.length > 4) return token.slice(0, -2);
  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 3) return token.slice(0, -1);
  return token;
}

/**
 * Deterministic offline embedding provider using SHA-256 feature hashing over normalized
 * tokens, simple word stems, and character trigrams. Produces reproducible unit-norm vectors
 * with meaningful lexical similarity so CI and local tests run with zero external API dependencies.
 */
export class DeterministicMockEmbeddingProvider implements EmbeddingProvider {
  public readonly name = 'mock';
  public readonly version: string;
  public readonly dimensions: number;

  constructor(options?: { version?: string; dimensions?: number }) {
    this.dimensions = options?.dimensions ?? 384;
    this.version = options?.version ?? `mock-v1-${this.dimensions}`;
  }

  public async embed(texts: readonly string[]): Promise<number[][]> {
    return texts.map((text) => this.embedSingle(text));
  }

  private embedSingle(text: string): number[] {
    const vec = new Float64Array(this.dimensions);
    const normalized = text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').trim();
    const tokens = normalized.split(/\s+/).filter((token) => token.length > 0);

    if (tokens.length === 0) {
      return l2Normalize(vec);
    }

    for (const token of tokens) {
      this.accumulateFeature(vec, `tok:${token}`, 2.0);
      const stem = simpleStem(token);
      if (stem !== token) {
        this.accumulateFeature(vec, `stem:${stem}`, 1.8);
      } else {
        this.accumulateFeature(vec, `stem:${token}`, 1.0);
      }
      if (token.length >= 3) {
        for (let i = 0; i <= token.length - 3; i += 1) {
          this.accumulateFeature(vec, `tri:${token.slice(i, i + 3)}`, 0.5);
        }
      }
    }

    return l2Normalize(vec);
  }

  private accumulateFeature(vec: Float64Array, feature: string, weight: number): void {
    const digest = createHash('sha256').update(feature).digest();
    for (let probe = 0; probe < 4; probe += 1) {
      const offset = probe * 4;
      const rawIndex = digest.readUInt32BE(offset);
      const index = rawIndex % this.dimensions;
      const signBit = digest[16 + probe] ?? 0;
      const sign = signBit % 2 === 0 ? 1 : -1;
      vec[index] = (vec[index] ?? 0) + sign * weight;
    }
  }
}

export interface OpenAIEmbeddingConfig {
  providerName: 'openai' | 'local';
  baseUrl: string;
  apiKey: string;
  model: string;
  dimensions: number;
  version: string;
  timeoutMs: number;
}

interface OpenAIEmbeddingResponse {
  data: Array<{ index: number; embedding: number[] }>;
}

/**
 * OpenAI-compatible HTTP embedding provider (supports OpenAI API and local Ollama/vLLM servers).
 */
export class OpenAICompatibleEmbeddingProvider implements EmbeddingProvider {
  public readonly name: string;
  public readonly version: string;
  public readonly dimensions: number;
  private readonly config: OpenAIEmbeddingConfig;

  constructor(config: OpenAIEmbeddingConfig) {
    if (config.providerName === 'openai' && config.apiKey.trim().length === 0) {
      throw new Error('OPENAI_API_KEY is required when AI_PROVIDER=openai');
    }
    this.name = config.providerName;
    this.version = config.version;
    this.dimensions = config.dimensions;
    this.config = config;
  }

  public async embed(texts: readonly string[]): Promise<number[][]> {
    if (texts.length === 0) {
      return [];
    }

    const endpoint = `${this.config.baseUrl.replace(/\/$/, '')}/embeddings`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.config.apiKey.trim().length > 0) {
      headers['Authorization'] = `Bearer ${this.config.apiKey}`;
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: this.config.model,
        input: texts,
        dimensions: this.config.dimensions,
      }),
      signal: AbortSignal.timeout(this.config.timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`Embedding provider request failed with HTTP ${response.status}`);
    }

    const payload = (await response.json()) as OpenAIEmbeddingResponse;
    if (!Array.isArray(payload.data) || payload.data.length !== texts.length) {
      throw new Error('Embedding provider returned unexpected payload length');
    }

    const sorted = [...payload.data].sort((a, b) => a.index - b.index);
    return sorted.map((item) => {
      if (item.embedding.length !== this.dimensions) {
        throw new Error(
          `Embedding dimension mismatch: expected ${this.dimensions}, got ${item.embedding.length}`,
        );
      }
      return item.embedding;
    });
  }
}
