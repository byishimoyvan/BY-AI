import { describe, it, expect } from 'vitest';
import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import { chunkText, extractText, KnowledgeService, InMemoryKnowledgeBackend } from './index';
import type { AIProvider } from '@by-ai-lab/ai';

function makeProvider(): AIProvider {
  return {
    async generate() {
      return { content: 'ok' };
    },
    async *stream() {},
    async embed(text: string) {
      // deterministic 4-dim embedding so search ranking is testable
      const vec = [0, 0, 0, 0];
      for (const ch of text) vec[0] = (vec[0] + ch.charCodeAt(0)) % 100;
      return vec;
    },
  } as AIProvider;
}

describe('chunkText', () => {
  it('keeps short text as one chunk', () => {
    expect(chunkText('hello world')).toEqual(['hello world']);
  });

  it('splits long text into overlapping chunks', () => {
    const text = Array.from({ length: 2000 }, (_, i) => `word${i} `).join('');
    const chunks = chunkText(text, { maxChunkChars: 400, overlapChars: 40 });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].length).toBeLessThanOrEqual(400);
  });

  it('returns empty array for empty text', () => {
    expect(chunkText('  ')).toEqual([]);
  });
});

describe('extractText', () => {
  it('reads markdown files', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'byai-kn-'));
    const f = path.join(dir, 'guide.md');
    await fs.writeFile(f, '# Guide\nHello BY AI.');
    const res = await extractText(f);
    expect(res.type).toBe('text');
    expect(res.text).toContain('Hello BY AI.');
  });

  it('rejects unsupported file types', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'byai-kn-'));
    const f = path.join(dir, 'blob.exe');
    await fs.writeFile(f, 'MZ...');
    await expect(extractText(f)).rejects.toMatchObject({ code: 'UNSUPPORTED_TYPE' });
  });
});

describe('KnowledgeService', () => {
  it('imports text, chunks it and makes it searchable', async () => {
    const svc = new KnowledgeService({
      backend: new InMemoryKnowledgeBackend(),
      provider: makeProvider(),
      defaultCollection: 'main',
    });
    const text = Array.from({ length: 300 }, (_, i) => `The quick brown fox jumps over lazy dog sentence number ${i}.`).join('\n');
    const result = await svc.importText({
      name: 'fox-guide.md',
      text,
      type: 'text',
    });
    expect(result.chunks).toBeGreaterThan(1);
    expect(result.collectionName).toBe('main');

    const hits = await svc.search('quick brown fox', { limit: 5 });
    expect(hits.length).toBeGreaterThan(0);
    const top = hits[0];
    expect(top.sourceName).toBe('fox-guide.md');
    expect(top.content.toLowerCase()).toContain('quick brown fox');

    const stats = await svc.stats();
    expect(stats.sources).toBe(1);
    expect(stats.embeddedChunks).toBeGreaterThan(0);
  });

  it('rejects empty content', async () => {
    const svc = new KnowledgeService({ backend: new InMemoryKnowledgeBackend() });
    await expect(
      svc.importText({ name: 'x.txt', text: '   ', type: 'text' })
    ).rejects.toMatchObject({ code: 'EMPTY_CONTENT' });
  });

  it('lists and deletes sources', async () => {
    const svc = new KnowledgeService({ backend: new InMemoryKnowledgeBackend() });
    const { sourceId } = await svc.importText({ name: 'a.txt', text: 'alpha content here', type: 'text' });
    expect((await svc.list()).length).toBe(1);
    expect(await svc.delete(sourceId)).toBe(true);
    expect((await svc.list()).length).toBe(0);
  });

  it('reports file-not-found for missing imports', async () => {
    const svc = new KnowledgeService({ backend: new InMemoryKnowledgeBackend() });
    await expect(svc.importFile(path.join(os.tmpdir(), 'does-not-exist-123.md'))).rejects.toMatchObject({
      code: 'FILE_NOT_FOUND',
    });
  });
});