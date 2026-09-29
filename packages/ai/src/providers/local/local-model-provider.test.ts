import http from 'http';
import type { AddressInfo } from 'net';
import { describe, expect, it, afterEach } from 'vitest';
import { detectOllama, LocalModelProvider, type OllamaInfo } from './local-model-provider';
import { ProviderRegistry } from '../registry';

/** Minimal Ollama-compatible server used to exercise the real HTTP contract. */
function startFakeOllama(opts: { models?: string[]; reply?: string; chatStatus?: number } = {}) {
  const models = opts.models ?? ['test-model'];
  const reply = opts.reply ?? 'hello from the local model';
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/tags')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: models.map((name) => ({ name })) }));
      return;
    }
    if (req.url?.startsWith('/api/chat')) {
      if (opts.chatStatus && opts.chatStatus !== 200) {
        res.writeHead(opts.chatStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'boom' }));
        return;
      }
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        let body: { stream?: boolean } = {};
        try {
          body = JSON.parse(raw || '{}');
        } catch {
          /* ignore */
        }
        if (body.stream) {
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
          res.write(`${JSON.stringify({ message: { content: reply }, done: false })}\n`);
          res.write(`${JSON.stringify({ message: { content: '' }, done: true, done_reason: 'stop' })}\n`);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            message: { role: 'assistant', content: reply },
            done: true,
            done_reason: 'stop',
            prompt_eval_count: 7,
            eval_count: 5,
          })
        );
      });
      return;
    }
    if (req.url?.startsWith('/api/embeddings')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ embedding: [0.1, 0.2, 0.3] }));
      return;
    }
    res.writeHead(404).end('{}');
  });
  return new Promise<{ baseUrl: string; close: () => Promise<void> }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

const notInstalled: OllamaInfo = { running: false, baseUrl: 'http://127.0.0.1:1', models: [], detail: 'nope' };
const servers: Array<() => Promise<void>> = [];
const noFreebuff = async () => ({
  installed: false,
  authState: 'requires_interactive_login' as const,
  detail: 'not installed (test)',
});

afterEach(async () => {
  while (servers.length) await servers.pop()!();
});

describe('detectOllama', () => {
  it('reports NOT running when nothing answers (never fakes a local model)', async () => {
    // Port 1 is reserved and never serves Ollama.
    const info = await detectOllama('http://127.0.0.1:1', 800);
    expect(info.running).toBe(false);
    expect(info.models).toEqual([]);
    expect(info.detail).toBeTruthy();
  });

  it('detects a real server and lists its models', async () => {
    const s = await startFakeOllama({ models: ['llama3.2', 'qwen2.5'] });
    servers.push(s.close);
    const info = await detectOllama(s.baseUrl, 2000);
    expect(info.running).toBe(true);
    expect(info.models).toEqual(['llama3.2', 'qwen2.5']);
  });

  it('reports a running server with no model as running but empty', async () => {
    const s = await startFakeOllama({ models: [] });
    servers.push(s.close);
    const info = await detectOllama(s.baseUrl, 2000);
    expect(info.running).toBe(true);
    expect(info.models).toHaveLength(0);
    expect(info.detail).toMatch(/no model/i);
  });
});

describe('LocalModelProvider', () => {
  it('generates a real completion over the Ollama contract', async () => {
    const s = await startFakeOllama({ reply: 'the answer is 42' });
    servers.push(s.close);
    const p = new LocalModelProvider({ baseUrl: s.baseUrl, model: 'test-model' });
    const res = await p.generate([{ role: 'user', content: 'what is the answer?' }]);
    expect(res.content).toBe('the answer is 42');
    expect(res.finishReason).toBe('stop');
    expect(res.usage?.totalTokens).toBe(12);
  });

  it('streams newline-delimited JSON', async () => {
    const s = await startFakeOllama({ reply: 'streamed text' });
    servers.push(s.close);
    const p = new LocalModelProvider({ baseUrl: s.baseUrl, model: 'test-model' });
    let text = '';
    for await (const ev of p.stream([{ role: 'user', content: 'hi' }])) {
      if (ev.type === 'text') text += ev.content ?? '';
    }
    expect(text).toBe('streamed text');
  });

  it('surfaces an HTTP error honestly instead of inventing an answer', async () => {
    const s = await startFakeOllama({ chatStatus: 500 });
    servers.push(s.close);
    const p = new LocalModelProvider({ baseUrl: s.baseUrl, model: 'test-model' });
    const res = await p.generate([{ role: 'user', content: 'hi' }]);
    expect(res.finishReason).toBe('error');
    expect(res.content).toMatch(/LOCAL MODEL ERROR/);
  });

  it('returns an empty embedding array when no embedding model is configured', async () => {
    const s = await startFakeOllama();
    servers.push(s.close);
    const p = new LocalModelProvider({ baseUrl: s.baseUrl, model: 'test-model' });
    expect(p.embeddingsConfigured).toBe(false);
    expect(await p.embed('hi')).toEqual([]);
  });

  it('embeds when an embedding model is configured', async () => {
    const s = await startFakeOllama();
    servers.push(s.close);
    const p = new LocalModelProvider({ baseUrl: s.baseUrl, model: 'm', embeddingModel: 'nomic-embed-text' });
    expect(p.embeddingsConfigured).toBe(true);
    expect(await p.embed('hi')).toEqual([0.1, 0.2, 0.3]);
  });
});

describe('ProviderRegistry local model selection', () => {
  it('selects the local model when one is really serving (no credits needed)', async () => {
    const s = await startFakeOllama({ models: ['llama3.2'] });
    servers.push(s.close);
    const reg = new ProviderRegistry({
      env: { AI_PROVIDER: 'auto' },
      detectFreebuff: noFreebuff,
      detectLocalModel: async () => detectOllama(s.baseUrl, 2000),
    });
    const report = await reg.detect();
    expect(report.activeKind).toBe('localmodel');
    const res = await reg.resolve();
    expect(res.kind).toBe('localmodel');
    expect(res.label).toContain('llama3.2');
  });

  it('never claims a local model when the probe says none is running', async () => {
    const reg = new ProviderRegistry({
      env: { AI_PROVIDER: 'auto' },
      detectFreebuff: noFreebuff,
      detectLocalModel: async () => notInstalled,
    });
    const report = await reg.detect();
    expect(report.activeKind).not.toBe('localmodel');
    const local = report.enginesAvailable.find((e) => e.kind === 'localmodel');
    expect(local?.usable).toBe(false);
  });

  it('falls back honestly when localmodel is forced but unavailable', async () => {
    const reg = new ProviderRegistry({
      env: { AI_PROVIDER: 'localmodel' },
      detectFreebuff: noFreebuff,
      detectLocalModel: async () => notInstalled,
    });
    const report = await reg.detect();
    expect(report.activeKind).toBe('local');
    expect(report.activeReason).toMatch(/no usable local model/i);
  });

  it('treats a running server with no pulled model as not usable', async () => {
    const s = await startFakeOllama({ models: [] });
    servers.push(s.close);
    const reg = new ProviderRegistry({
      env: { AI_PROVIDER: 'auto' },
      detectFreebuff: noFreebuff,
      detectLocalModel: async () => detectOllama(s.baseUrl, 2000),
    });
    const report = await reg.detect();
    expect(report.activeKind).not.toBe('localmodel');
  });
});
