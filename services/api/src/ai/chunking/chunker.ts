import { createHash } from 'node:crypto';
import type { UserRole } from '../../domain/roles.js';

export interface TextChunk {
  chunkIndex: number;
  content: string;
  tokenCount: number;
}

export interface ChunkOptions {
  maxTokens?: number;
  overlapTokens?: number;
}

/**
 * Normalizes whitespace and line endings deterministically before hashing or chunking.
 */
export function normalizeText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Computes a stable SHA-256 fingerprint across document text, ACL roles, and embedding version
 * so permission or model version updates trigger re-indexing automatically.
 */
export function computeContentHash(params: {
  title: string;
  content: string;
  allowedRoles: readonly UserRole[];
  embeddingVersion: string;
}): string {
  const sortedRoles = [...new Set(params.allowedRoles)].sort();
  const canonicalPayload = JSON.stringify({
    title: normalizeText(params.title),
    content: normalizeText(params.content),
    allowedRoles: sortedRoles,
    embeddingVersion: params.embeddingVersion,
  });
  return createHash('sha256').update(canonicalPayload).digest('hex');
}

/**
 * Splits normalized text into deterministic overlapping word-token chunks.
 */
export function chunkText(rawText: string, options: ChunkOptions = {}): TextChunk[] {
  const maxTokens = options.maxTokens ?? 180;
  const overlapTokens = options.overlapTokens ?? 30;

  if (maxTokens < 10) {
    throw new Error('maxTokens must be at least 10');
  }
  if (overlapTokens < 0 || overlapTokens >= maxTokens) {
    throw new Error('overlapTokens must be >= 0 and strictly less than maxTokens');
  }

  const normalized = normalizeText(rawText);
  if (normalized.length === 0) {
    return [];
  }

  const words = normalized.split(/\s+/).filter((w) => w.length > 0);
  if (words.length <= maxTokens) {
    return [
      {
        chunkIndex: 0,
        content: words.join(' '),
        tokenCount: words.length,
      },
    ];
  }

  const step = maxTokens - overlapTokens;
  const chunks: TextChunk[] = [];
  let start = 0;
  let chunkIndex = 0;

  while (start < words.length) {
    const slice = words.slice(start, start + maxTokens);
    chunks.push({
      chunkIndex,
      content: slice.join(' '),
      tokenCount: slice.length,
    });
    if (start + maxTokens >= words.length) {
      break;
    }
    start += step;
    chunkIndex += 1;
  }

  return chunks;
}
