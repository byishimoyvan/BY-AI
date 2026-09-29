import { describe, it, expect } from 'vitest';
import { buildRegistry, familyOf, roleOf } from '../src/registry';
import type { DetectedModel } from '../src/types';

function m(name: string, reachable = true, extra: Partial<DetectedModel> = {}): DetectedModel {
  return { name, capabilities: { vision: false, embeddings: false }, reachable, source: 'ollama', ...extra };
}

describe('model registry', () => {
  it('marks only reachable models as ready, not installed-but-offline ones', () => {
    const v = buildRegistry({
      detected: [m('qwen3:4b'), m('deepseek-r1:8b', false, { detail: 'server is not running' })],
    });
    expect(v.readyCount).toBe(1);
    expect(v.totalCount).toBe(2);
    const offline = v.profiles.find((p) => p.modelName === 'deepseek-r1:8b');
    expect(offline?.reachable).toBe(false);
    expect(offline?.health).toBe('failed');
    const ready = v.profiles.find((p) => p.modelName === 'qwen3:4b');
    expect(ready?.reachable).toBe(true);
    expect(ready?.loaded).toBe(false);
  });

  it('derives roles centrally from capability + name facts only', () => {
    const v = buildRegistry({
      detected: [
        m('qwen3:4b', true, { capabilities: { vision: false, embeddings: false } }),
        m('qwen2.5-coder:3b'),
        m('deepseek-r1:8b'),
        m('gemma3:12b', true, { capabilities: { vision: true, embeddings: false } }),
        m('nomic-embed-text', true, { capabilities: { vision: false, embeddings: true } }),
      ],
    });
    const byName = (n: string) => v.profiles.find((p) => p.modelName === n)!;
    expect(byName('qwen3:4b').role).toBe('GENERAL');
    expect(byName('qwen2.5-coder:3b').role).toBe('CODER');
    expect(byName('deepseek-r1:8b').role).toBe('REASONER');
    expect(byName('gemma3:12b').role).toBe('VISION');
    expect(byName('nomic-embed-text').role).toBe('EMBEDDER');
  });

  it('never claims vision/embeddings when neither probe nor catalog said so', () => {
    const v = buildRegistry({ detected: [m('mystery-model')] });
    const p = v.profiles[0]!;
    expect(p.vision).toBe(false);
    expect(p.embeddings).toBe(false);
    expect(p.capabilities.vision).toBe(false);
  });

  it('estimates memory from real size, honestly', () => {
    const v = buildRegistry({ detected: [m('llama3.2:3b', true, { sizeBytes: 2_300_000_000 }) ] });
    expect(v.profiles[0]?.estimatedMemoryGB).toBe(2.1);
  });

  it('families classify known families', () => {
    expect(familyOf('deepseek-r1:1.5b')).toBe('Reasoning');
    expect(familyOf('qwen3-coder:8b')).toBe('Coder');
    expect(familyOf('moondream:latest')).toBe('Vision');
    expect(familyOf('nomic-embed-text')).toBe('Embedding');
    expect(familyOf('llama3.2:3b')).toBe('General');
  });

  it('assigns every profile a fallback order of the other model ids', () => {
    const v = buildRegistry({ detected: [m('a'), m('b'), m('c')] });
    for (const p of v.profiles) {
      expect(p.fallbackOrder).toHaveLength(2);
      expect(p.fallbackOrder).not.toContain(p.id);
    }
  });

  it('roleOf falls back to GENERAL for offline models', () => {
    const v = buildRegistry({ detected: [m('deepseek-r1:8b', false)] });
    expect(v.profiles[0]?.role).toBe('GENERAL');
    expect(roleOf(m('something-coder', false), v.profiles[0]!)).toBe('GENERAL');
  });
});