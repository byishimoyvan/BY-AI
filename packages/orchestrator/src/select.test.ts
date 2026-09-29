import { describe, it, expect } from 'vitest';
import { selectPlan } from '../src/select';
import { buildRegistry } from '../src/registry';
import { classifyRequest } from '../src/classify';

function roster(models: Array<[string, boolean?]>, caps: Record<string, { vision?: boolean; embeddings?: boolean }> = {}) {
  return buildRegistry({
    detected: models.map(([name, reachable]) => ({
      name,
      source: 'ollama',
      reachable: reachable ?? true,
      capabilities: { vision: caps[name]?.vision ?? false, embeddings: caps[name]?.embeddings ?? false },
    })),
  });
}

const GENERAL = buildRegistry({
  detected: [
    { name: 'qwen3:0.6b', source: 'ollama', reachable: true, capabilities: { vision: false, embeddings: false }, sizeBytes: 402_653_184 },
    { name: 'qwen3:4b', source: 'ollama', reachable: true, capabilities: { vision: false, embeddings: false } },
    { name: 'llama3.2:3b', source: 'ollama', reachable: true, capabilities: { vision: false, embeddings: false }, sizeBytes: 2_300_000_000 },
  ],
});

describe('model selector', () => {
  it('de-escalates: a cheap question uses a fast general model, not the biggest', () => {
    const plan = selectPlan(classifyRequest({ text: 'explain photosynthesis', category: 'NORMAL_AI' }), GENERAL);
    expect(plan.steps[0]?.model).toBe('qwen3:0.6b');
    expect(plan.deEscalated).toBe(true);
    expect(plan.noneReason).toBeUndefined();
  });

  it('does not automatically use the biggest model (BEST CAPABLE, not BIGGEST)', () => {
    const plan = selectPlan(classifyRequest({ text: 'quick question', category: 'NORMAL_AI' }), GENERAL);
    expect(plan.steps[0]?.model).not.toBe('llama3.2:3b');
  });

  it('routes coding tasks to coding models when available', () => {
    const reg = roster([
      ['qwen3:4b'],
      ['qwen2.5-coder:3b'],
      ['deepseek-r1:8b'],
    ]);
    const plan = selectPlan(classifyRequest({ text: 'write python that reads a csv', category: 'CODE' }), reg);
    expect(plan.steps[0]?.model).toBe('qwen2.5-coder:3b');
  });

  it('routes reasoning tasks to reasoning models', () => {
    const reg = roster([
      ['qwen3:4b'],
      ['deepseek-r1:8b'],
    ]);
    const plan = selectPlan(classifyRequest({ text: 'think deeply about this difficult problem', category: 'NORMAL_AI' }), reg);
    expect(plan.steps[0]?.model).toBe('deepseek-r1:8b');
  });

  it('never sends an image to a text-only model', () => {
    const reg = roster([['qwen3:4b']]);
    const plan = selectPlan(
      classifyRequest({ text: 'what is in this image?', category: 'NORMAL_AI', attachments: [{ name: 'x.png', kind: 'png' }] }),
      reg
    );
    expect(plan.steps).toHaveLength(0);
    expect(plan.noneReason).toContain('No compatible local vision model');
  });

  it('picks a vision model when one exists', () => {
    const reg = roster([['qwen3:4b'], ['gemma3:12b'], ['moondream:latest']], { 'gemma3:12b': { vision: true }, 'moondream:latest': { vision: true } });
    const plan = selectPlan(
      classifyRequest({ text: 'describe this image', category: 'NORMAL_AI', attachments: [{ name: 'x.png', kind: 'png' }] }),
      reg
    );
    expect(plan.steps[0]?.role).toBe('VISION');
    expect(plan.steps[0]?.model).toMatch(/gemma3|moondream/);
  });

  it('chooses an embedding model for knowledge tasks', () => {
    const reg = roster([['qwen3:4b'], ['nomic-embed-text']], { 'nomic-embed-text': { embeddings: true } });
    const plan = selectPlan(classifyRequest({ text: 'search my documents', category: 'KNOWLEDGE' }), reg);
    expect(plan.needsEmbedding).toBe(true);
    expect(plan.embeddingModel).toBe('nomic-embed-text');
  });

  it('respects a manual override when installed', () => {
    const plan = selectPlan(classifyRequest({ text: 'hello', category: 'NORMAL_AI' }), GENERAL, { preferredModel: 'llama3.2:3b' });
    expect(plan.steps[0]?.model).toBe('llama3.2:3b');
  });

  it('is honest when the manual override is not available', () => {
    const plan = selectPlan(classifyRequest({ text: 'hello', category: 'NORMAL_AI' }), GENERAL, { preferredModel: 'foo:bar' });
    expect(plan.steps).toHaveLength(0);
    expect(plan.noneReason).toContain('not installed and reachable');
  });

  it('returns no plan (honestly) when nothing is reachable', () => {
    const reg = roster([['qwen3:4b', false], ['deepseek-r1:8b', false]]);
    const plan = selectPlan(classifyRequest({ text: 'hello', category: 'NORMAL_AI' }), reg);
    expect(plan.steps).toHaveLength(0);
    expect(plan.noneReason).toBeTruthy();
  });

  it('respects a memory cap and never plans an oversized model', () => {
    const big = buildRegistry({
      detected: [
        { name: 'qwen3:0.6b', source: 'ollama', reachable: true, capabilities: { vision: false, embeddings: false } },
        { name: 'llama3.2:3b', source: 'ollama', reachable: true, capabilities: { vision: false, embeddings: false }, sizeBytes: 2_300_000_000 },
      ],
    });
    const plan = selectPlan(classifyRequest({ text: 'hello', category: 'NORMAL_AI' }), big, { settings: { maxMemoryGB: 1 } });
    expect(plan.steps[0]?.model).toBe('qwen3:0.6b');
    expect(plan.steps.every((s) => s.model !== 'llama3.2:3b')).toBe(true);
  });
});