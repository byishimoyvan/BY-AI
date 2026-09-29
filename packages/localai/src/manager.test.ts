import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findOllamaBinary, isSafeModelName, ollamaVersion } from './binary';
import { DEFAULT_MODEL, isEmbeddingModel, isVisionModel, normalizeModelName } from './catalog';
import { LocalModelManager } from './manager';
import { pullModel, removeModel, toInstalledModels } from './models';
import { probeServer } from './server';
import {
  StubOptions,
  assertStubRuns,
  freePort,
  makeTempDir,
  stubCalls,
  updateStub,
  waitForHttp,
  writeStub,
} from './stub-helper';

const tempDirs: string[] = [];
const spawned: Array<{ kill(): void }> = [];

function newStubDir(options: StubOptions = {}): { dir: string; binary: string } {
  const dir = makeTempDir('localai');
  tempDirs.push(dir);
  return { dir, binary: writeStub(dir, options) };
}

afterEach(() => {
  while (spawned.length) {
    try {
      spawned.pop()?.kill();
    } catch {
      /* already gone */
    }
  }
  delete process.env.OLLAMA_BINARY;
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('catalog', () => {
  it('adds the default tag only when a model has none', () => {
    expect(normalizeModelName('qwen2.5:0.5b')).toBe('qwen2.5:0.5b');
    expect(normalizeModelName('llama3.2')).toBe('llama3.2:latest');
    expect(normalizeModelName('  ')).toBe('');
  });

  it('knows which models see images and which produce embeddings', () => {
    expect(isVisionModel('qwen2.5vl:3b')).toBe(true);
    expect(isVisionModel('qwen2.5:0.5b')).toBe(false);
    expect(isEmbeddingModel('nomic-embed-text:latest')).toBe(true);
    expect(isEmbeddingModel('qwen2.5:0.5b')).toBe(false);
  });

  it('offers a default model that is in the catalog', async () => {
    const { MODEL_CATALOG } = await import('./catalog');
    expect(MODEL_CATALOG.map((entry) => entry.name)).toContain(DEFAULT_MODEL);
  });

  it('never lists a model without an approximate size', async () => {
    const { MODEL_CATALOG } = await import('./catalog');
    for (const entry of MODEL_CATALOG) {
      expect(entry.approxBytes).toBeGreaterThan(0);
      expect(entry.name).toMatch(/:/);
    }
  });
});

describe('probeServer', () => {
  it('reports NOT running, with a reason, when nothing is listening', async () => {
    const port = await freePort();
    const probe = await probeServer(`http://127.0.0.1:${port}`, 1500);
    expect(probe.running).toBe(false);
    expect(probe.models).toEqual([]);
    expect(probe.detail).toMatch(/no local model server/i);
  });

  it('reads the models a real server reports, with their real sizes', async () => {
    const port = await freePort();
    const body = JSON.stringify({
      models: [
        {
          name: 'qwen2.5:0.5b',
          size: 397_000_000,
          modified_at: '2026-01-01T00:00:00Z',
          details: { parameter_size: '0.5B', quantization_level: 'Q4_0', family: 'qwen2' },
        },
      ],
    });
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(body);
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

    try {
      const probe = await probeServer(`http://127.0.0.1:${port}`);
      expect(probe.running).toBe(true);
      expect(probe.models).toHaveLength(1);
      expect(probe.models[0]).toMatchObject({
        name: 'qwen2.5:0.5b',
        sizeBytes: 397_000_000,
        parameterSize: '0.5B',
        quantization: 'Q4_0',
        family: 'qwen2',
      });
      expect(probe.detail).toContain('qwen2.5:0.5b');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('treats an unreadable response as not running rather than crashing', async () => {
    const port = await freePort();
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('this is not json');
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    try {
      const probe = await probeServer(`http://127.0.0.1:${port}`);
      expect(probe.running).toBe(false);
      expect(probe.detail).toMatch(/could not read/i);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('reports an invalid URL honestly', async () => {
    const probe = await probeServer('not-a-url', 500);
    expect(probe.running).toBe(false);
    expect(probe.detail).toMatch(/not a valid url/i);
  });
});

describe('binary discovery', () => {
  it('finds the executable named by OLLAMA_BINARY', async () => {
    const { binary } = newStubDir({ version: '9.9.9' });
    process.env.OLLAMA_BINARY = binary;
    expect(findOllamaBinary()).toBe(binary);
    await expect(ollamaVersion(binary)).resolves.toContain('9.9.9');
  });

  it('treats OLLAMA_BINARY as an override: a missing path means not installed', () => {
    // This must stay true even on a machine where a real Ollama sits on PATH
    // or in the standard install locations: an explicit OLLAMA_BINARY that
    // does not exist is never silently replaced by some other binary.
    process.env.OLLAMA_BINARY = path.join(os.tmpdir(), 'definitely-not-here', 'ollama.exe');
    expect(findOllamaBinary()).toBeUndefined();
  });

  it('runs a spawnable stub (guards the whole suite on Windows)', async () => {
    const { binary } = newStubDir({ version: '1.2.3' });
    await expect(assertStubRuns(binary)).resolves.toContain('1.2.3');
  });
});

describe('model listing', () => {
  it('merges runtime facts with catalog knowledge', () => {
    const merged = toInstalledModels([
      { name: 'qwen2.5:0.5b', sizeBytes: 10, parameterSize: '0.5B' },
      { name: 'nomic-embed-text:latest', sizeBytes: 20 },
      { name: 'some-other-model:7b', sizeBytes: 30 },
    ]);
    expect(merged[0]).toMatchObject({ name: 'qwen2.5:0.5b', sizeBytes: 10, parameterSize: '0.5B' });
    expect(merged[0].embeddings).toBeUndefined();
    expect(merged[1].embeddings).toBe(true);
    expect(merged[2]).toMatchObject({ name: 'some-other-model:7b' });
  });
});

describe('pullModel', () => {
  it('reports real progress percentages and finishes', async () => {
    const { binary } = newStubDir();
    const seen: number[] = [];
    const result = await pullModel({
      binary,
      model: 'qwen2.5:0.5b',
      onProgress: (p) => {
        if (typeof p.percent === 'number') seen.push(p.percent);
      },
    });
    expect(seen).toContain(12);
    expect(seen).toContain(100);
    expect(result.done).toBe(true);
    expect(result.percent).toBe(100);
  });

  it('normalizes a tag without one before calling the CLI', async () => {
    const { dir, binary } = newStubDir();
    await pullModel({ binary, model: 'llama3.2' });
    expect(stubCalls(dir)).toContain('pull llama3.2:latest');
  });

  it('fails loudly when the runtime rejects the model', async () => {
    const { binary } = newStubDir({ pullOutput: 'FAIL' });
    await expect(pullModel({ binary, model: 'nope:does-not-exist' })).rejects.toThrow(/exited with code/i);
  });

  it('treats "already exists" as success rather than an error', async () => {
    const { binary } = newStubDir({ pullOutput: "model 'x:latest' already exists", pullExit: 1 });
    const result = await pullModel({ binary, model: 'x' });
    expect(result.done).toBe(true);
    expect(result.status).toBe('already installed');
  });
});

describe('removeModel', () => {
  it('passes a normalized name to the runtime', async () => {
    const { dir, binary } = newStubDir();
    await removeModel(binary, 'qwen2.5:0.5b');
    expect(stubCalls(dir)).toContain('rm qwen2.5:0.5b');
  });

  it('rejects an empty name', async () => {
    const { binary } = newStubDir();
    await expect(removeModel(binary, '   ')).rejects.toThrow(/not a valid model name/i);
  });
});

describe('model name validation', () => {
  it('accepts ordinary Ollama tags', () => {
    for (const name of ['qwen2.5:0.5b', 'llama3.2:1b', 'library/qwen3:8b', 'my-model_v2:latest']) {
      expect(isSafeModelName(name)).toBe(true);
    }
  });

  it('rejects names that could smuggle a second shell command', () => {
    for (const name of [
      'x & del /q C:\\',
      'x && calc',
      'x | more',
      'x; rm -rf /',
      'x`whoami`',
      'x$(id)',
      '',
      '   ',
      '-rf',
      'a'.repeat(200),
    ]) {
      expect(isSafeModelName(name)).toBe(false);
    }
  });

  it('blocks a malicious name before it can reach the runtime', async () => {
    const { dir, binary } = newStubDir();
    await expect(pullModel({ binary, model: 'evil & del /q C:\\' })).rejects.toThrow(/not a valid model name/i);
    await expect(removeModel(binary, 'evil & calc')).rejects.toThrow(/not a valid model name/i);
    // Nothing may have been executed.
    expect(stubCalls(dir)).toEqual([]);
  });
});

describe('LocalModelManager.status', () => {
  it('says nothing is installed and offers to install it', async () => {
    // OLLAMA_BINARY override pointing at nothing => installed must be false,
    // even if a real Ollama exists elsewhere on this machine.
    process.env.OLLAMA_BINARY = path.join(makeTempDir('empty'), 'ollama.exe');
    // An explicit unused port: the default 11434 may have a real server on it.
    const port = await freePort();
    const manager = new LocalModelManager({ workspaceRoot: makeTempDir('ws'), baseUrl: `http://127.0.0.1:${port}` });
    const status = await manager.status();
    expect(status.installed).toBe(false);
    expect(status.serverRunning).toBe(false);
    expect(status.owner).toBe('none');
    expect(status.problems.join(' ')).toMatch(/not installed/i);
    expect(status.detail).toMatch(/no local model runtime/i);
  });

  it('reports a running server with models as the user\'s own runtime', async () => {
    const port = await freePort();
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          models: [
            { name: 'qwen2.5:0.5b', size: 400_000_000, details: { parameter_size: '0.5B' } },
            { name: 'nomic-embed-text:latest', size: 275_000_000 },
          ],
        })
      );
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    try {
      const manager = new LocalModelManager({ workspaceRoot: makeTempDir('ws'), baseUrl: `http://127.0.0.1:${port}` });
      const status = await manager.status();
      expect(status.serverRunning).toBe(true);
      expect(status.owner).toBe('user');
      expect(status.managedByApp).toBe(false);
      expect(status.modelCount).toBe(2);
      // The embedding-only model must never be chosen as the chat model.
      expect(status.selectedModel).toBe('qwen2.5:0.5b');
      expect(status.problems).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('flags a running server that has no model yet', async () => {
    const port = await freePort();
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [] }));
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    try {
      const manager = new LocalModelManager({ workspaceRoot: makeTempDir('ws'), baseUrl: `http://127.0.0.1:${port}` });
      const status = await manager.status();
      expect(status.serverRunning).toBe(true);
      expect(status.modelCount).toBe(0);
      expect(status.problems.join(' ')).toMatch(/no model/i);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('LocalModelManager server lifecycle', () => {
  let baseUrl: string;
  let port: number;
  let binary: string;
  let workspace: string;

  beforeEach(async () => {
    port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    const stub = newStubDir({ serveDelayMs: 150, models: [{ name: 'qwen2.5:0.5b', size: 1 }] });
    binary = stub.binary;
    process.env.OLLAMA_BINARY = binary;
    workspace = makeTempDir('ws');
  });

  it('starts a server it owns and stops only that one', async () => {
    const manager = new LocalModelManager({ workspaceRoot: workspace, baseUrl });
    expect(await waitForHttp(`${baseUrl}/api/tags`, 1000)).toBe(false);

    const started = await manager.start();
    expect(started.serverRunning).toBe(true);
    expect(started.managedByApp).toBe(true);
    expect(started.owner).toBe('app');
    expect(started.selectedModel).toBe('qwen2.5:0.5b');

    const stopped = await manager.stop();
    expect(stopped.serverRunning).toBe(false);
    expect(stopped.managedByApp).toBe(false);
    await manager.dispose();
  });

  it('refuses to duplicate a server the user already runs', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'qwen2.5:1.5b', size: 2 }] }));
    });
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    try {
      const manager = new LocalModelManager({ workspaceRoot: workspace, baseUrl });
      const status = await manager.start();
      expect(status.owner).toBe('user');
      expect(status.managedByApp).toBe(false);
      expect(status.selectedModel).toBe('qwen2.5:1.5b');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('surfaces a server that dies on startup instead of hanging', async () => {
    updateStub(path.dirname(binary), { serveFail: 'address already in use' });
    const manager = new LocalModelManager({ workspaceRoot: workspace, baseUrl });
    await expect(manager.start()).rejects.toThrow(/stopped immediately|address already in use/i);
    await manager.dispose();
  });

  it('pulls a model through the runtime and then sees it listed', async () => {
    const manager = new LocalModelManager({ workspaceRoot: workspace, baseUrl });
    const result = await manager.pull('qwen2.5:0.5b');
    expect(result.progress.done).toBe(true);
    expect(result.appeared).toBe(true);
    expect(result.status.modelCount).toBe(1);
    expect(result.status.selectedModel).toBe('qwen2.5:0.5b');
    await manager.dispose();
  });

  it('refuses overlapping operations', async () => {
    const manager = new LocalModelManager({ workspaceRoot: workspace, baseUrl });
    // Deliberately not awaited: the point is that a second operation arrives
    // while the first is still holding the lock.
    const first = manager.start();
    await expect(manager.stop()).rejects.toThrow(/already busy/i);
    await first;
    await manager.dispose();
  });

  it('cannot pull when the runtime is not installed', async () => {
    // The missing OLLAMA_BINARY override forces the honest not-installed path;
    // without it this test once reached the user's REAL Ollama and pulled for
    // real (then timed out). It must never spawn anything here.
    process.env.OLLAMA_BINARY = path.join(makeTempDir('none'), 'ollama.exe');
    const manager = new LocalModelManager({ workspaceRoot: workspace, baseUrl });
    await expect(manager.pull('qwen2.5:0.5b')).rejects.toThrow(/not installed/i);
    await expect(manager.start()).rejects.toThrow(/not installed/i);
    expect(await manager.ensureServer()).toBe(false);
  });

  it('skips the download when the runtime already exists', async () => {
    const manager = new LocalModelManager({ workspaceRoot: workspace, baseUrl });
    const result = await manager.installRuntime();
    expect(result.status.installed).toBe(true);
    expect(result.removedInstaller).toBe(false);
  });
});
