import { describe, expect, it } from 'vitest';
import { chunkText, computeContentHash, normalizeText } from '../../src/ai/chunking/chunker.js';

describe('chunker', () => {
  it('normalizes whitespace and line endings deterministically', () => {
    const raw = '  Line one\r\n\r\n\r\n\tLine   two   ';
    expect(normalizeText(raw)).toBe('Line one\n\nLine two');
  });

  it('produces single chunk for short text and empty array for whitespace', () => {
    expect(chunkText('   \n\t  ')).toEqual([]);
    expect(chunkText('Short task description here')).toEqual([
      {
        chunkIndex: 0,
        content: 'Short task description here',
        tokenCount: 4,
      },
    ]);
  });

  it('splits long text into overlapping chunks with deterministic indices', () => {
    const words = Array.from({ length: 35 }, (_, idx) => `word${idx}`);
    const chunks = chunkText(words.join(' '), { maxTokens: 15, overlapTokens: 5 });

    expect(chunks.length).toBe(3);
    expect(chunks[0]?.chunkIndex).toBe(0);
    expect(chunks[0]?.tokenCount).toBe(15);
    expect(chunks[1]?.chunkIndex).toBe(1);
    // Overlap of 5 words: word10..word14 appear at end of chunk 0 and start of chunk 1
    expect(chunks[1]?.content.startsWith('word10 word11 word12 word13 word14')).toBe(true);
    expect(chunks[2]?.chunkIndex).toBe(2);
    expect(chunks[2]?.content.endsWith('word34')).toBe(true);
  });

  it('rejects invalid chunking parameters', () => {
    expect(() => chunkText('hello world', { maxTokens: 5 })).toThrow();
    expect(() => chunkText('hello world', { maxTokens: 20, overlapTokens: 20 })).toThrow();
  });

  it('changes content hash when text, roles, or embedding version change', () => {
    const base = computeContentHash({
      title: 'Auth Hardening',
      content: 'Rotate refresh tokens',
      allowedRoles: ['org_owner', 'project_manager'],
      embeddingVersion: 'mock-v1-384',
    });

    const sameDifferentRoleOrder = computeContentHash({
      title: 'Auth Hardening',
      content: 'Rotate refresh tokens',
      allowedRoles: ['project_manager', 'org_owner'],
      embeddingVersion: 'mock-v1-384',
    });
    expect(sameDifferentRoleOrder).toBe(base);

    const changedRole = computeContentHash({
      title: 'Auth Hardening',
      content: 'Rotate refresh tokens',
      allowedRoles: ['org_owner'],
      embeddingVersion: 'mock-v1-384',
    });
    expect(changedRole).not.toBe(base);

    const changedVersion = computeContentHash({
      title: 'Auth Hardening',
      content: 'Rotate refresh tokens',
      allowedRoles: ['org_owner', 'project_manager'],
      embeddingVersion: 'openai-v2-384',
    });
    expect(changedVersion).not.toBe(base);
  });
});
