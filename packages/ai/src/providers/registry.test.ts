import { describe, it, expect } from 'vitest';
import { ProviderRegistry } from './registry';
import { FreebuffInfo } from './freebuff/freebuff';
import type { OllamaInfo } from './local/local-model-provider';

const notInstalled: FreebuffInfo = {
  installed: false,
  authState: 'requires_interactive_login',
  detail: 'not installed (test)',
};

/**
 * Every registry test pins the local-model probe so selection is deterministic
 * and never depends on whether a model server happens to run on the machine.
 */
const noLocalModel = async (): Promise<OllamaInfo> => ({
  running: false,
  baseUrl: 'http://127.0.0.1:1',
  models: [],
  detail: 'no local model server (test)',
});

const installedNotAuthed: FreebuffInfo = {
  installed: true,
  version: '9.9.9',
  authState: 'requires_interactive_login',
  detail: 'installed but interactive login required (test)',
};

describe('ProviderRegistry', () => {
  it('uses the deterministic local engine when no AI is configured (never bricks)', async () => {
    const reg = new ProviderRegistry({
      env: {},
      detectFreebuff: async () => notInstalled,
      detectLocalModel: noLocalModel,
    });
    const report = await reg.detect();
    expect(report.activeKind).toBe('local');
    const res = await reg.resolve();
    expect(res.kind).toBe('local');
    expect(res.label).toMatch(/local/i);
  });

  it('prefers Freebuff when explicitly selected and installed', async () => {
    const reg = new ProviderRegistry({
      env: { AI_PROVIDER: 'freebuff' },
      detectFreebuff: async () => installedNotAuthed,
      detectLocalModel: noLocalModel,
    });
    const report = await reg.detect();
    expect(report.activeKind).toBe('freebuff');
    const res = await reg.resolve();
    expect(res.kind).toBe('freebuff');
  });

  it('falls back to local when AI_PROVIDER=freebuff but Freebuff is missing (honest, no faking)', async () => {
    const reg = new ProviderRegistry({
      env: { AI_PROVIDER: 'freebuff' },
      detectFreebuff: async () => notInstalled,
      detectLocalModel: noLocalModel,
    });
    const report = await reg.detect();
    expect(report.activeKind).toBe('local');
    expect(report.activeReason).toMatch(/not installed/i);
  });

  it('does NOT auto-select OpenAI just because a key exists (no credit dependency)', async () => {
    const reg = new ProviderRegistry({
      env: { AI_API_KEY: 'sk-test-key', AI_MODEL: 'gpt-4o' },
      detectFreebuff: async () => notInstalled,
      detectLocalModel: async () => ({
        running: true,
        baseUrl: 'http://127.0.0.1:9',
        models: ['llama3.2'],
        detail: 'ok',
      }),
    });
    const report = await reg.detect();
    // A configured-but-unfunded key must not win over free local inference.
    expect(report.activeKind).toBe('localmodel');
    expect(report.openai.configured).toBe(true);
  });

  /**
   * Regression test for the real gap: a key with NO local model and no Freebuff.
   * The old auto chain selected OpenAI here, which meant a key left in a .env
   * could be spent without the user ever asking. A configured key is not
   * consent, so a paid engine must require an explicit AI_PROVIDER=openai.
   */
  it('never spends a configured OpenAI key without an explicit opt-in', async () => {
    const reg = new ProviderRegistry({
      env: { AI_API_KEY: 'sk-test-key', AI_MODEL: 'gpt-4o' },
      detectFreebuff: async () => notInstalled,
      detectLocalModel: noLocalModel,
    });
    const report = await reg.detect();
    expect(report.activeKind).not.toBe('openai');
    expect(report.activeKind).toBe('local');
    expect(report.activeReason).toMatch(/not use it automatically/i);
    expect(report.activeReason).toMatch(/AI_PROVIDER=openai/);
    // The key is still reported as configured, so the status screen can explain
    // exactly how to enable it.
    expect(report.openai.configured).toBe(true);
  });

  it('never auto-selects OpenAI even when it is the only configured engine', async () => {
    const reg = new ProviderRegistry({
      env: { AI_PROVIDER: 'auto', AI_API_KEY: 'sk-test-key' },
      detectFreebuff: async () => notInstalled,
      detectLocalModel: noLocalModel,
    });
    const report = await reg.detect();
    expect(report.activeKind).toBe('local');
    const res = await reg.resolve();
    expect(res.kind).toBe('local');
  });

  it('prefers Freebuff over a configured OpenAI key in auto mode', async () => {
    const reg = new ProviderRegistry({
      env: { AI_API_KEY: 'sk-test-key', AI_MODEL: 'gpt-4o' },
      detectFreebuff: async () => installedNotAuthed,
      detectLocalModel: noLocalModel,
    });
    const report = await reg.detect();
    expect(report.activeKind).toBe('freebuff');
  });

  it('says plainly that no AI model is available (no pretending)', async () => {
    const reg = new ProviderRegistry({
      env: {},
      detectFreebuff: async () => notInstalled,
      detectLocalModel: noLocalModel,
    });
    const report = await reg.detect();
    expect(report.activeKind).toBe('local');
    expect(report.activeReason).toMatch(/NO AI MODEL AVAILABLE/);
    // The reason must tell the user how to fix it.
    expect(report.activeReason).toMatch(/ollama/i);
    expect(report.activeReason).toMatch(/freebuff/i);
  });

  it('does not advertise the deterministic engine as intelligence', async () => {
    const reg = new ProviderRegistry({
      env: {},
      detectFreebuff: async () => notInstalled,
      detectLocalModel: noLocalModel,
    });
    const report = await reg.detect();
    const local = report.enginesAvailable.find((e) => e.kind === 'local');
    expect(local?.usable).toBe(true);
    expect(local?.note).toMatch(/no intelligence/i);
  });

  it('marks a configured paid engine as opt-in rather than active', async () => {
    const reg = new ProviderRegistry({
      env: { AI_API_KEY: 'sk-test-key', AI_MODEL: 'gpt-4o' },
      detectFreebuff: async () => notInstalled,
      detectLocalModel: noLocalModel,
    });
    const report = await reg.detect();
    const openai = report.enginesAvailable.find((e) => e.kind === 'openai');
    expect(openai?.usable).toBe(true);
    expect(openai?.note).toMatch(/NOT used automatically/i);
    expect(openai?.note).toMatch(/AI_PROVIDER=openai/);
  });

  it('never claims an AI engine when nothing is available (honest local fallback)', async () => {
    const reg = new ProviderRegistry({
      env: { AI_PROVIDER: 'local' },
      detectFreebuff: async () => notInstalled,
      detectLocalModel: noLocalModel,
    });
    const report = await reg.detect();
    expect(report.activeKind).toBe('local');
  });

  it('resolves OpenAI when explicitly selected with AI_PROVIDER=openai', async () => {
    const reg = new ProviderRegistry({
      env: { AI_PROVIDER: 'openai', AI_API_KEY: 'sk-test-key', AI_MODEL: 'gpt-4o' },
      detectFreebuff: async () => notInstalled,
      detectLocalModel: noLocalModel,
    });
    const report = await reg.detect();
    expect(report.activeKind).toBe('openai');
    expect(report.openai.configured).toBe(true);
    const res = await reg.resolve();
    expect(res.kind).toBe('openai');
  });

  it('reports each engine honestly (usable flags match reality)', async () => {
    const reg = new ProviderRegistry({
      env: { AI_PROVIDER: 'auto' },
      detectFreebuff: async () => installedNotAuthed,
      detectLocalModel: noLocalModel,
    });
    const report = await reg.detect();
    const freebuff = report.enginesAvailable.find((e) => e.kind === 'freebuff');
    const openai = report.enginesAvailable.find((e) => e.kind === 'openai');
    const local = report.enginesAvailable.find((e) => e.kind === 'local');
    expect(freebuff?.usable).toBe(true);
    expect(openai?.usable).toBe(false);
    expect(local?.usable).toBe(true);
  });

  it('never leaks the OpenAI key into the report', async () => {
    const reg = new ProviderRegistry({
      env: { AI_API_KEY: 'sk-super-secret', AI_MODEL: 'gpt-4o' },
      detectFreebuff: async () => notInstalled,
      detectLocalModel: noLocalModel,
    });
    const text = JSON.stringify(await reg.detect());
    expect(text).not.toContain('sk-super-secret');
  });
});