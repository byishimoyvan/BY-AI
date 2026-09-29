import { describe, expect, it } from 'vitest';
import http from 'http';
import { LocalModelProvider } from './local-model-provider';

/** Grabs a free loopback port so the stub never fights a real service. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

describe('phase 9: LocalModelProvider images + inference', () => {
  it('sends attached images in the Ollama message shape (vision path)', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const port = await freePort();
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        seen.push(JSON.parse(raw));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: { content: 'I see an image' }, done_reason: 'stop', eval_count: 3 }));
      });
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

    try {
      const provider = new LocalModelProvider({ baseUrl: `http://127.0.0.1:${port}`, model: 'qwen2.5vl:3b' });
      const res = await provider.generate([
        { role: 'user', content: 'What is in this image?', images: ['aGVsbG8='] },
      ]);
      expect(res.content).toBe('I see an image');
      const body = seen[0] as { messages: Array<{ role: string; content: string; images?: string[] }> };
      expect(body.messages[0].images).toEqual(['aGVsbG8=']);
      expect(body.messages[0].content).toBe('What is in this image?');
    } finally {
      server.close();
    }
  });

  it('omits the images field entirely for plain text chat', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const port = await freePort();
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        seen.push(JSON.parse(raw));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: { content: 'ok' }, done_reason: 'stop' }));
      });
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    try {
      const provider = new LocalModelProvider({ baseUrl: `http://127.0.0.1:${port}`, model: 'qwen2.5:0.5b' });
      await provider.generate([{ role: 'user', content: 'hi' }]);
      const body = seen[0] as { messages: Array<Record<string, unknown>> };
      expect('images' in body.messages[0]).toBe(false);
    } finally {
      server.close();
    }
  });

  it('performs a real round-trip against a stub Ollama server (READY test)', async () => {
    const port = await freePort();
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: { content: 'BY AI LOCAL MODEL READY' }, done_reason: 'stop', prompt_eval_count: 5, eval_count: 6 }));
      });
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    try {
      const provider = new LocalModelProvider({ baseUrl: `http://127.0.0.1:${port}`, model: 'stub' });
      const res = await provider.generate([
        { role: 'system', content: 'Respond with exactly: BY AI LOCAL MODEL READY' },
        { role: 'user', content: 'Respond with exactly: BY AI LOCAL MODEL READY' },
      ]);
      expect(res.content.trim()).toBe('BY AI LOCAL MODEL READY');
      expect(res.usage?.totalTokens).toBe(11);
    } finally {
      server.close();
    }
  });
});
