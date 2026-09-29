import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import {
  KnowledgeService,
  InMemoryKnowledgeBackend,
  JsonFileKnowledgeBackend,
  extractTextFromBuffer,
  walkDirectory,
  validateUrl,
  tmpKnowledgeFile,
} from './index';
import { extractDocxText } from './docx';
import { UrlIngestError } from './url-ingest';
import type { AIProvider } from '@by-ai-lab/ai';

// ---- deterministic embed provider (4-dim) ----
function makeProvider(): AIProvider {
  return {
    async generate() {
      return { content: 'ok' };
    },
    async *stream() {},
    async embed(text: string) {
      const vec = [0, 0, 0, 0];
      for (const ch of text) vec[0] = (vec[0] + ch.charCodeAt(0)) % 100;
      return vec;
    },
  } as AIProvider;
}

// ---- minimal ZIP (deflate) builder for DOCX fixtures ----
function buildZip(entries: Array<{ name: string; content: string }>): Buffer {
  const locals: Buffer[] = [];
  let offset = 0;
  const cdParts: Buffer[] = [];
  for (const e of entries) {
    const data = zlib.deflateRawSync(Buffer.from(e.content, 'utf-8'));
    const nameBuf = Buffer.from(e.name, 'utf-8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(Buffer.byteLength(e.content, 'utf-8'), 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const localBody = Buffer.concat([local, nameBuf, data]);
    locals.push(localBody);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(Buffer.byteLength(e.content, 'utf-8'), 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(Buffer.concat([cd, nameBuf]));
    offset += localBody.length;
  }
  const joinedLocals = Buffer.concat(locals);
  const joinedCd = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(joinedCd.length, 12);
  eocd.writeUInt32LE(joinedLocals.length, 16);
  return Buffer.concat([joinedLocals, joinedCd, eocd]);
}

async function tmpDir(): Promise<string> {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'byai-kn7-'));
}

describe('DOCX extraction (hand-rolled zip + XML)', () => {
  it('extracts paragraphs from a real minimal docx', async () => {
    const zip = buildZip([
      {
        name: 'word/document.xml',
        content:
          '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
          '<w:p><w:r><w:t>Hello BY AI DOCX</w:t></w:r></w:p>' +
          '<w:p><w:r><w:t>Paragraph two with a </w:t></w:r><w:r><w:tab/><w:t>tab</w:t></w:r></w:p>' +
          '</w:body></w:document>',
      },
    ]);
    const text = extractDocxText(zip);
    expect(text).toContain('Hello BY AI DOCX');
    expect(text).toContain('Paragraph two');
    expect(text).toContain('tab');
  });

  it('extractTextFromBuffer recognizes docx via extension or mime', () => {
    const zip = buildZip([{ name: 'word/document.xml', content: '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Buffer docx works</w:t></w:r></w:p></w:body></w:document>' }]);
    expect(extractTextFromBuffer(zip, 'report.docx').text).toContain('Buffer docx works');
    expect(
      extractTextFromBuffer(zip, 'report', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document').text
    ).toContain('Buffer docx works');
  });

  it('throws a meaningful error for a non-zip buffer', () => {
    expect(() => extractDocxText(Buffer.from('not a zip at all'))).toThrow();
  });
});

describe('walkDirectory (ignore rules + safety excludes)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await tmpDir();
    fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.md'), '# A');
    fs.writeFileSync(path.join(dir, 'build.out.md'), '# ignored by gitignore');
    fs.writeFileSync(path.join(dir, 'lib', 'util.js'), 'const x = 1;');
    fs.writeFileSync(path.join(dir, 'node_modules', 'dep.js'), 'module.exports = 1;');
    fs.writeFileSync(path.join(dir, '.env'), 'AI_API_KEY=sk-danger');
    fs.writeFileSync(path.join(dir, 'secret.env'), 'S=1');
    fs.writeFileSync(path.join(dir, 'id_rsa'), 'BEGIN RSA PRIVATE KEY');
    fs.writeFileSync(path.join(dir, '.gitignore'), 'build.out.*\n');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('skips node_modules, gitignored files and secret-like files', async () => {
    const files = await walkDirectory(dir);
    const rels = files.map((f) => f.relPath).sort();
    expect(rels).toEqual(['a.md', 'lib/util.js']);
  });

  it('honours .byaiignore in addition to .gitignore', async () => {
    fs.writeFileSync(path.join(dir, 'b.md'), '# B');
    fs.writeFileSync(path.join(dir, '.byaiignore'), 'b.md\nlib/\n');
    const files = await walkDirectory(dir);
    expect(files.map((f) => f.relPath)).toEqual(['a.md']);
  });
});

describe('URL ingestion (guards + extraction)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function stubFetch(pages: Array<{ url: string; ok: boolean; status: number; body: string; contentType?: string }>) {
    const blockers: string[] = [];
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      blockers.push(url);
      const hit = pages.find((p) => url === p.url || url.endsWith(p.url));
      if (hit) {
        return {
          ok: hit.ok,
          status: hit.status,
          headers: new Map([['content-type', hit.contentType ?? null]]),
          url,
          text: async () => hit.body,
        } as unknown as Response;
      }
      return { ok: false, status: 404, headers: new Map(), url, text: async () => '' } as unknown as Response;
    }) as unknown as typeof fetch;
    return blockers;
  }

  it('blocks private / loopback hosts (SSRF guard)', () => {
    const codeOf = (fn: () => unknown): string | null => {
      try {
        fn();
        return null;
      } catch (e) {
        return (e as UrlIngestError).code;
      }
    };
    expect(codeOf(() => validateUrl('http://127.0.0.1:3000/secret'))).toBe('BLOCKED_HOST');
    expect(codeOf(() => validateUrl('http://localhost/docs'))).toBe('BLOCKED_HOST');
    expect(codeOf(() => validateUrl('http://192.168.1.5/admin'))).toBe('BLOCKED_HOST');
    expect(codeOf(() => validateUrl('ftp://example.com/x'))).toBe('UNSUPPORTED_PROTOCOL');
    expect(codeOf(() => validateUrl('https://api.example.com/v1'))).toBeNull();
  });

  it('honours robots.txt disallow rules', async () => {
    const blockers = stubFetch([
      { url: 'https://example.com/robots.txt', ok: true, status: 200, body: 'User-agent: *\nDisallow: /private', contentType: 'text/plain' },
      { url: 'https://example.com/private/page', ok: true, status: 200, body: '<p>secret skin</p>', contentType: 'text/html' },
    ]);
    await expect(importUrl('https://example.com/private/page')).rejects.toMatchObject({ code: 'ROBOTS_DISALLOWED' });
    expect(blockers.some((b) => b.endsWith('/robots.txt'))).toBe(true);
  });

  it('extracts readable text from an HTML page', async () => {
    stubFetch([
      { url: 'https://example.com/robots.txt', ok: false, status: 404, body: '', contentType: 'text/plain' },
      {
        url: 'https://example.com/api-docs',
        ok: true,
        status: 200,
        body:
          '<html><head><title>API Docs</title></head><body>' +
          '<nav>Menu junk</nav><article><h1>Authentication</h1>' +
          '<p>Use OAuth2 bearer tokens with /api/login.</p></article>',
        contentType: 'text/html',
      },
    ]);
    const r = await importUrl('https://example.com/api-docs');
    expect(r.type).toBe('html');
    expect(r.text).toContain('OAuth2');
    expect(r.text).not.toContain('Menu junk');
    expect(r.title).toBe('API Docs');
  });

  async function importUrl(raw: string) {
    const { fetchUrl } = await import('./url-ingest');
    const extracted = await fetchUrl(raw);
    return extracted;
  }
});

describe('KnowledgeService honesty + dedupe + persistence', () => {
  it('reports keyword fallback honestly when no provider is configured', async () => {
    const svc = new KnowledgeService({ backend: new InMemoryKnowledgeBackend() });
    await svc.importText({ name: 'login.md', text: 'Login uses OAuth2 bearer tokens on /api/login.', type: 'text' });
    const stats = await svc.stats();
    expect(stats.vectorReady).toBe(false);
    expect(stats.keywordReady).toBe(true);
    const { hits, report } = await svc.searchDetailed('login tokens');
    expect(report.vectorActive).toBe(false);
    expect(report.mode).toBe('keyword');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].mode).toBe('keyword');
  });

  it('enables vector mode and relevance tiers when embeddings work', async () => {
    const svc = new KnowledgeService({ backend: new InMemoryKnowledgeBackend(), provider: makeProvider() });
    await svc.importText({ name: 'auth.md', text: 'Authentication flow: POST /api/login returns a Bearer access token.', type: 'text' });
    const stats = await svc.stats();
    expect(stats.vectorReady).toBe(true);
    const { report } = await svc.searchDetailed('login token auth');
    expect(report.vectorActive).toBe(true);
  });

  it('dedupes identical re-imports into one source (UPDATED status)', async () => {
    const svc = new KnowledgeService({ backend: new InMemoryKnowledgeBackend() });
    const first = await svc.importText({ name: 'same.txt', text: 'content v1 unique', type: 'text' });
    const second = await svc.importText({ name: 'same.txt', text: 'content v1 unique', type: 'text' });
    expect(second.sourceId).toBe(first.sourceId);
    expect((await svc.list()).length).toBe(1);
    const rec = await svc.inspect(first.sourceId);
    expect(rec?.status).toBe('UPDATED');
  });

  it('searches with per-source dedupe so one document does not crowd others', async () => {
    const svc = new KnowledgeService({ backend: new InMemoryKnowledgeBackend(), provider: makeProvider() });
    const docA = Array.from({ length: 40 }, (_, i) => `The deploy pipeline runs every Friday at noon step ${i}.`).join(' ');
    await svc.importText({ name: 'a.md', text: docA, type: 'text' });
    await svc.importText({ name: 'b.md', text: 'Deploy uses OAuth2 strongly and mentions Friday for deploys.', type: 'text' });
    const hits = await svc.search('deploy friday', { limit: 10 });
    const sources = new Set(hits.map((h) => h.sourceName));
    expect(sources.size).toBe(2);
  });

  it('importFile returns redacted flag when the document contains secret patterns', async () => {
    const dir = await tmpDir();
    const f = path.join(dir, 'creds.md');
    fs.writeFileSync(f, '# Config\npassword: hunter2\nURI postgresql://admin:hunter2@db:5432/app');
    const svc = new KnowledgeService({ backend: new InMemoryKnowledgeBackend() });
    const r = await svc.importFile(f);
    expect(r.redacted).toBe(true);
    const rec = await svc.inspect(r.sourceId);
    expect(rec?.content).not.toContain('hunter2');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('persists and reloads sources from a JSON file backend', async () => {
    const file = tmpKnowledgeFile();
    const svc1 = new KnowledgeService({
      backend: new JsonFileKnowledgeBackend(file),
      provider: makeProvider(),
      defaultCollection: 'persist',
    });
    const { sourceId } = await svc1.importText({ name: 'note.md', text: 'persisted fact about persistence', type: 'text' });
    const svc2 = new KnowledgeService({ backend: new JsonFileKnowledgeBackend(file) });
    const rec = await svc2.inspect(sourceId);
    expect(rec?.name).toBe('note.md');
    expect(rec?.collectionName).toBe('persist');
    expect(rec?.content).toContain('persisted fact');
    const hits = await svc2.search('persisted fact');
    expect(hits.length).toBeGreaterThan(0);
    fs.rmSync(file, { force: true });
  });
});