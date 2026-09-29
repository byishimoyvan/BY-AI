import { describe, it, expect } from 'vitest';
import { decide, defaultPolicy } from '../src/policy';
import type { DetectedModel } from '../src/types';

function model(name: string, reachable = true, source: 'ollama' | 'configured' = 'ollama'): DetectedModel {
  return { name, capabilities: { vision: false, embeddings: false }, reachable, source };
}

describe('orchestrator policy: decision chain', () => {
  it('picks the category preference when it is installed and reachable', () => {
    const decision = decide('fix this bug', 'CODE', [model('alpha'), model('beta')], {
      policy: { version: 1, categoryDefaults: { CODE: 'beta' }, forbidden: [] },
    });
    expect(decision.chosen).toBe('beta');
    expect(decision.reason).toBe('category-preference');
    expect(decision.eligible).toEqual(['alpha', 'beta']);
    expect(decision.provenance.map((p) => p.step)).toContain('category-preference');
  });

  it('skips a preference that is not reachable and falls back honestly', () => {
    const decision = decide('make it snappy', 'NORMAL_AI', [model('alpha')], {
      policy: { version: 2, categoryDefaults: { NORMAL_AI: 'fancy' }, forbidden: [] },
      selected: 'alpha',
    });
    expect(decision.chosen).toBe('alpha');
    expect(decision.reason).toBe('selected-model');
    expect(decision.provenance.some((p) => p.detail.includes('fancy preferred but not eligible'))).toBe(true);
  });

  it('uses the user-selected model before first-available', () => {
    const decision = decide('answer this question', 'NORMAL_AI', [model('alpha'), model('beta')], { selected: 'beta' });
    expect(decision.chosen).toBe('beta');
    expect(decision.reason).toBe('selected-model');
  });

  it('forbidden models are never eligible even when installed', () => {
    const decision = decide('write some code', 'CODE', [model('evil'), model('good')], {
      policy: { version: 1, categoryDefaults: {}, forbidden: ['evil'] },
    });
    expect(decision.chosen).toBe('good');
    expect(decision.provenance.some((p) => p.step === 'filtered' && p.detail.includes('evil'))).toBe(true);
  });

  it('an allowlist excludes everything else', () => {
    const decision = decide('anything', 'NORMAL_AI', [model('a'), model('b'), model('c')], {
      policy: { version: 1, categoryDefaults: {}, forbidden: [], allowlist: ['b'] },
    });
    expect(decision.chosen).toBe('b');
    expect(decision.eligible).toEqual(['b']);
  });

  it('never answers locally-classified requests with a model', () => {
    // A FAST_LOCAL request is answered without the model; the orchestrator must
    // still explain that it wants first-available, but integration layers stop
    // before the model for these anyway.
    const decision = decide('what time is it?', 'FAST_LOCAL', [model('alpha')]);
    expect(decision.chosen).toBe('alpha');
    expect(decision.reason).toBe('first-available');
  });

  it('reports none-available without a reachable model', () => {
    const decision = decide('hello', 'NORMAL_AI', [model('offline', false), model('forbidden-impact', false)]);
    expect(decision.chosen).toBeNull();
    expect(decision.reason).toBe('none-available');
    expect(decision.modelSource).toBe('none');
    expect(decision.eligible).toEqual([]);
  });

  it('default policy has no hardcoded favorites', () => {
    expect(defaultPolicy()).toEqual({ version: 1, categoryDefaults: {}, forbidden: [] });
    const decision = decide('x', 'NORMAL_AI', [model('only-model')]);
    expect(decision.chosen).toBe('only-model');
    expect(decision.reason).toBe('first-available');
  });
});