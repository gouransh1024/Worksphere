import { describe, expect, it, vi } from 'vitest';
import {
  DeterministicMockEmbeddingProvider,
  OpenAICompatibleEmbeddingProvider,
} from '../../src/ai/embeddings/provider.js';

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return dot;
}

describe('EmbeddingProvider', () => {
  it('generates reproducible unit-norm vectors in mock mode', async () => {
    const provider = new DeterministicMockEmbeddingProvider({ dimensions: 384 });
    const [vec1] = await provider.embed(['Enforce optimistic locking on task updates']);
    const [vec2] = await provider.embed(['Enforce optimistic locking on task updates']);

    expect(vec1).toHaveLength(384);
    expect(vec1).toEqual(vec2);

    const norm = Math.sqrt((vec1 ?? []).reduce((acc, v) => acc + v * v, 0));
    expect(norm).toBeCloseTo(1.0, 3);
  });

  it('handles empty text without returning a zero vector', async () => {
    const provider = new DeterministicMockEmbeddingProvider({ dimensions: 384 });
    const [vec] = await provider.embed(['   ']);
    expect(vec?.[0]).toBe(1);
  });

  it('ranks lexically related text higher than unrelated text in mock mode', async () => {
    const provider = new DeterministicMockEmbeddingProvider({ dimensions: 384 });
    const [queryVec, soc2Vec, cssVec] = await provider.embed([
      'SOC2 security audit access rotation',
      'Quarterly SOC2 security audit checklist and access token rotation',
      'Frontend CSS grid layout alignment for sidebar navigation',
    ]);

    expect(queryVec && soc2Vec && cssVec).toBeTruthy();
    const simSoc2 = cosineSimilarity(queryVec!, soc2Vec!);
    const simCss = cosineSimilarity(queryVec!, cssVec!);
    expect(simSoc2).toBeGreaterThan(simCss);
  });

  it('requires API key when configured for openai provider', () => {
    expect(
      () =>
        new OpenAICompatibleEmbeddingProvider({
          providerName: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: '',
          model: 'text-embedding-3-small',
          dimensions: 384,
          version: 'openai-v1',
          timeoutMs: 5000,
        }),
    ).toThrow(/OPENAI_API_KEY/);
  });

  it('fails cleanly on HTTP errors from OpenAI-compatible endpoint', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));

    const provider = new OpenAICompatibleEmbeddingProvider({
      providerName: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test-placeholder',
      model: 'text-embedding-3-small',
      dimensions: 384,
      version: 'openai-v1',
      timeoutMs: 5000,
    });

    await expect(provider.embed(['hello'])).rejects.toThrow(/HTTP 401/);
    fetchSpy.mockRestore();
  });
});
