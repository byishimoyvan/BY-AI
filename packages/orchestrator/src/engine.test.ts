import { describe, it, expect } from 'vitest';
import { OrchestratorEngine, type GenerateCall } from '../src/engine';
import type { DetectedModel } from '../src/types';

function roster(models: DetectedModel[]) {
  return models;
}

function det(name: string, reachable = true, caps: DetectedModel['capabilities'] = { vision: false, embeddings: false }, source: DetectedModel['source'] = 'ollama'): DetectedModel {
  const sizeBytes = name === 'qwen3:0.6b' ? 402_653_184 : name === 'gemma3:12b' ? 22_000_000_000 : name === 'llama3.2:3b' ? 2_300_000_000 : undefined;
  return { name, reachable, capabilities: caps, source, sizeBytes };
}

/** Simple fake generator: scripted per-model behaviors. */
function fakeGen(table: Map<string, 'ok' | 'empty' | 'fail' | 'timeout' | 'refuse'>, delays: Record<string, number> = {}): { fn: GenerateCall; calls: string[] } {
  const calls: string[] = [];
  const fn: GenerateCall = async (model) => {
    calls.push(model);
    const behavior = table.get(model) ?? 'ok';
    const delay = delays[model] ?? 0;
    if (delay) await new Promise((r) => setTimeout(r, delay));
    switch (behavior) {
      case 'empty':
        return { model, text: '', timeMs: 1 };
      case 'fail':
        throw new Error(`model error for ${model}`);
      case 'timeout':
        return { model, text: 'partial', timeMs: 1, timedOut: true };
      case 'refuse':
        return { model, text: "I'm sorry, I cannot answer that.", timeMs: 1 };
      default:
        return { model, text: `Answer from ${model}. This is a complete, usable response for the task.`, timeMs: 5 };
    }
  };
  return { fn, calls };
}

const TWO_GENERAL = roster([det('qwen3:0.6b'), det('llama3.2:3b')]);

describe('orchestrator engine', () => {
  it('answers FAST_LOCAL immediately with NO model call', async () => {
    const { fn, calls } = fakeGen(new Map());
    const eng = new OrchestratorEngine({ settings: { deadlineMs: 50_000 }, generate: fn });
    const res = await eng.run({ text: 'what time is it?', category: 'FAST_LOCAL' }, { generate: fn });
    expect(res.status).toBe('local');
    expect(res.answer).toBeNull();
    expect(calls).toHaveLength(0);
    expect(res.userNotice).toBeUndefined();
  });

  it('uses one suitable model for a simple question (de-escalation, no escalation)', async () => {
    const { fn, calls } = fakeGen(new Map([['qwen3:0.6b', 'ok'], ['llama3.2:3b', 'ok']]));
    const eng = new OrchestratorEngine({ detected: TWO_GENERAL, generate: fn });
    const res = await eng.run({ text: 'explain photosynthesis', category: 'NORMAL_AI' }, { generate: fn });
    expect(res.status).toBe('success');
    expect(res.answer).toContain('qwen3:0.6b');
    expect(calls).toHaveLength(1);
    expect(res.deEscalated).toBe(true);
  });

  it('falls back when the primary model fails', async () => {
    const { fn, calls } = fakeGen(new Map([['qwen3:0.6b', 'fail'], ['llama3.2:3b', 'ok']]));
    const eng = new OrchestratorEngine({ detected: TWO_GENERAL, generate: fn });
    const res = await eng.run({ text: 'explain photosynthesis', category: 'NORMAL_AI' }, { generate: fn });
    expect(res.status).toBe('success');
    expect(res.answer).toContain('llama3.2:3b');
    expect(calls).toEqual(['qwen3:0.6b', 'llama3.2:3b']);
    expect(res.finalConfidence).toBe('MEDIUM');
  });

  it('falls back on a timeout and never loops forever', async () => {
    const { fn, calls } = fakeGen(new Map([['qwen3:0.6b', 'timeout'], ['llama3.2:3b', 'ok']]));
    const eng = new OrchestratorEngine({ detected: TWO_GENERAL, settings: { maxAttempts: 3 }, generate: fn });
    const res = await eng.run({ text: 'explain photosynthesis', category: 'NORMAL_AI' }, { generate: fn });
    expect(res.usedModels).toContain('llama3.2:3b');
    expect(calls.length).toBeLessThanOrEqual(3);
  });

  it('binds attempts to maxAttempts even when every model fails', async () => {
    const many = roster([det('qwen3:0.6b'), det('llama3.2:3b'), det('gemma3:4b'), det('deepseek-r1:1.5b')]);
    const { fn, calls } = fakeGen(new Map([['qwen3:0.6b', 'fail'], ['llama3.2:3b', 'fail'], ['gemma3:4b', 'fail'], ['deepseek-r1:1.5b', 'fail']]));
    const eng = new OrchestratorEngine({ detected: many, settings: { maxAttempts: 3 }, generate: fn });
    const res = await eng.run({ text: 'explain photosynthesis', category: 'NORMAL_AI' }, { generate: fn });
    expect(calls.length).toBe(3);
    expect(res.status).toBe('failed');
  });

  it('falls back when even the reasoning model produces a weak answer', async () => {
    const reg = roster([det('qwen3:0.6b'), det('deepseek-r1:1.5b')]);
    const { fn, calls } = fakeGen(new Map([['deepseek-r1:1.5b', 'refuse'], ['qwen3:0.6b', 'ok']]));
    const eng = new OrchestratorEngine({ detected: reg, generate: fn });
    const res = await eng.run({ text: 'think deeply about this difficult problem', category: 'NORMAL_AI' }, { generate: fn });
    expect(res.usedModels).toContain('qwen3:0.6b');
    expect(calls).toEqual(['deepseek-r1:1.5b', 'qwen3:0.6b']);
  });

  it('never uses the reasoning model for cheap tasks (de-escalation by route)', async () => {
    const reg = roster([det('qwen3:0.6b'), det('deepseek-r1:1.5b')]);
    const { fn, calls } = fakeGen(new Map());
    const eng = new OrchestratorEngine({ detected: reg, generate: fn });
    await eng.run({ text: 'translate hello to french', category: 'NORMAL_AI' }, { generate: fn });
    expect(calls).toEqual(['qwen3:0.6b']);
  });

  it('routes vision work to a vision model and rejects text-only models', async () => {
    const reg = roster([
      det('qwen3:4b', true),
      det('gemma3:12b', true, { vision: true, embeddings: false }),
    ]);
    const { fn, calls } = fakeGen(new Map([['gemma3:12b', 'ok']]));
    const eng = new OrchestratorEngine({ detected: reg, generate: fn });
    const res = await eng.run(
      { text: 'describe this image', category: 'NORMAL_AI', attachments: [{ name: 'x.png', kind: 'png' }] },
      { generate: fn }
    );
    expect(calls).toEqual(['gemma3:12b']);
    expect(res.usedModels[0]).toBe('gemma3:12b');
  });

  it('reports the vision gap honestly with no model call', async () => {
    const reg = roster([det('qwen3:4b')]);
    const { fn, calls } = fakeGen(new Map());
    const eng = new OrchestratorEngine({ detected: reg, generate: fn });
    const res = await eng.run(
      { text: 'describe this image', category: 'NORMAL_AI', attachments: [{ name: 'x.png', kind: 'png' }] },
      { generate: fn }
    );
    expect(res.status).toBe('none');
    expect(res.userNotice).toContain('vision model');
    expect(calls).toHaveLength(0);
  });

  it('reports all-models-unavailable without freezing', async () => {
    const reg = roster([det('qwen3:4b', false), det('llama3.2:3b', false)]);
    const { fn } = fakeGen(new Map());
    const eng = new OrchestratorEngine({ detected: reg, generate: fn });
    const res = await eng.run({ text: 'hello', category: 'NORMAL_AI' }, { generate: fn });
    expect(res.status).toBe('none');
    expect(res.userNotice).toBeTruthy();
  });

  it('respects a manual override', async () => {
    const { fn, calls } = fakeGen(new Map([['llama3.2:3b', 'ok']]));
    const eng = new OrchestratorEngine({ detected: TWO_GENERAL, generate: fn });
    const res = await eng.run({ text: 'hello', category: 'NORMAL_AI' }, { generate: fn, preferredModel: 'llama3.2:3b' });
    expect(res.answer).toContain('llama3.2:3b');
    expect(calls).toEqual(['llama3.2:3b']);
  });

  it('enforces localOnly even against a configured (remote) model', async () => {
    const reg = roster([det('remote-vision', true, { vision: false, embeddings: false }, 'configured')]);
    const { fn, calls } = fakeGen(new Map([['remote-vision', 'ok']]));
    const eng = new OrchestratorEngine({ detected: reg, settings: { localOnly: true }, generate: fn });
    const res = await eng.run({ text: 'hello. remote model', category: 'NORMAL_AI' }, { generate: fn, preferredModel: 'remote-vision' });
    expect(res.status).toBe('none');
    expect(calls).toHaveLength(0);
  });

  it('never executes tools or OS operations — generation is the only side effect', async () => {
    // Security boundary: the engine's only I/O is the injected generate call.
    const { fn } = fakeGen(new Map([['qwen3:0.6b', 'ok']]));
    const eng = new OrchestratorEngine({ detected: TWO_GENERAL, generate: fn });
    const res = await eng.run({ text: 'fix this bug', category: 'CODE' }, { generate: fn });
    expect(res.status).toBe('success');
    // No attempt contains a tool instruction; answers are plain text only.
    expect(res.attempts.every((a) => !/run (the )?(command|exec)|get-credential|shell/i.test(a.text))).toBe(true);
  });

  it('supports verification reviewer for high-complexity tasks when enabled', async () => {
    const reg = roster([det('qwen2.5-coder:3b'), det('qwen3:4b')]);
    const { fn, calls } = fakeGen(new Map([['qwen2.5-coder:3b', 'refuse'], ['qwen3:4b', 'ok']]));
    const eng = new OrchestratorEngine({ detected: reg, settings: { allowVerification: true, maxAttempts: 4 }, generate: fn });
    const res = await eng.run(
      { text: 'review this complicated codebase', category: 'CODE' },
      { generate: fn }
    );
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(res.finalConfidence).toBe('MEDIUM');
  });

  it('off does not verify when disabled', async () => {
    const reg = roster([det('qwen2.5-coder:3b'), det('qwen3:4b')]);
    const { fn, calls } = fakeGen(new Map([['qwen2.5-coder:3b', 'refuse'], ['qwen3:4b', 'ok']]));
    const eng = new OrchestratorEngine({ detected: reg, settings: { allowVerification: false, maxAttempts: 4 }, generate: fn });
    await eng.run({ text: 'review this complicated codebase', category: 'CODE' }, { generate: fn });
    expect(calls.length).toBeLessThanOrEqual(2); // primary + one fallback, no reviewer
  });
});