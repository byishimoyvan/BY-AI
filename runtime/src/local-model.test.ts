import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { BYAIRuntime } from './runtime';

/** Keeps the suite hermetic: tests that force OLLAMA_BINARY restore it after. */
const savedOllamaBinary = process.env.OLLAMA_BINARY;
afterEach(() => {
  if (savedOllamaBinary === undefined) delete process.env.OLLAMA_BINARY;
  else process.env.OLLAMA_BINARY = savedOllamaBinary;
});

/**
 * Creates a runtime pointed at a throwaway workspace. No Ollama server needs
 * to exist: status() must report honestly that nothing is running.
 */
async function makeRuntime(): Promise<{ runtime: BYAIRuntime; dir: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byai-localmodel-'));
  // Force the not-installed path for binary discovery. An explicit
  // OLLAMA_BINARY that does not exist is an override: discovery must NOT fall
  // back to a real Ollama on this machine (that would let a test pull or
  // remove the user's actual models). The fake path lives inside the temp
  // workspace so it can never collide with a real install.
  process.env.OLLAMA_BINARY = path.join(dir, 'missing-runtime', 'ollama.exe');
  const runtime = await BYAIRuntime.create({
    env: {
      BYAI_WORKSPACE_ROOT: dir,
      BYAI_DEFAULT_SHELL: 'cmd',
      AI_API_KEY: '',
      AI_MODEL: '',
      // A port nothing listens on, so the probe fails fast and honestly.
      AI_OLLAMA_URL: 'http://127.0.0.1:1',
    },
  });
  return { runtime, dir };
}

describe('phase 9: runtime local-model management', () => {
  it('reports an honest status when no runtime is installed', async () => {
    const { runtime, dir } = await makeRuntime();
    try {
      const status = await runtime.localModelStatus();
      expect(status.serverRunning).toBe(false);
      expect(status.models).toEqual([]);
      // On a machine without Ollama this must say NOT installed, not pretend.
      if (!status.serverRunning) {
        expect(status.detail.length).toBeGreaterThan(0);
      }
    } finally {
      await runtime.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists the selected default model and clears it on removal', async () => {
    const { runtime, dir } = await makeRuntime();
    try {
      const result = await runtime.selectLocalModel('qwen2.5:0.5b');
      expect(result.ok).toBe(true);
      // Nothing is installed here, so installed=false must be reported.
      expect(result.installed).toBe(false);
      expect(result.detail).toContain('NOT installed yet');
      expect(runtime.selectedLocalModel()).toBe('qwen2.5:0.5b');

      // Simulate a persisted state reload through a fresh runtime: selection
      // lives in the workspace state file.
      const again = await BYAIRuntime.create({
        env: { BYAI_WORKSPACE_ROOT: dir, BYAI_DEFAULT_SHELL: 'cmd', AI_OLLAMA_URL: 'http://127.0.0.1:1' },
      });
      expect(again.selectedLocalModel()).toBe('qwen2.5:0.5b');
      await again.dispose();

      // Removing requires the runtime binary; with the not-installed override
      // the error must be explicit and fast (no real binary, no real spawn).
      await expect(runtime.localModelRemove('qwen2.5:0.5b')).rejects.toThrow(/not installed/i);
    } finally {
      await runtime.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('inference test fails honestly when no server/model exists', async () => {
    const { runtime, dir } = await makeRuntime();
    try {
      const result = await runtime.localModelInferenceTest(5_000);
      expect(result.ok).toBe(false);
      expect(result.detail.toLowerCase()).toMatch(/offline|no usable model|not installed/);
    } finally {
      await runtime.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exposes the downloadable catalog with approximate sizes', async () => {
    const { runtime, dir } = await makeRuntime();
    try {
      const catalog = runtime.modelCatalog();
      expect(catalog.length).toBeGreaterThan(0);
      for (const entry of catalog) {
        expect(entry.name.length).toBeGreaterThan(0);
        expect(entry.approxBytes).toBeGreaterThan(0);
      }
      expect(catalog.some((c) => c.vision)).toBe(true);
      expect(catalog.some((c) => c.embeddings)).toBe(true);
    } finally {
      await runtime.dispose();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
