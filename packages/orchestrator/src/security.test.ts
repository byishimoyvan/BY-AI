import { describe, it, expect } from 'vitest';
import { OrchestratorEngine } from '../src/engine';
import { selectPlan } from '../src/select';
import { buildRegistry } from '../src/registry';

/**
 * Security boundary tests: the orchestrator must never weaken BY AI's
 * approval/security layer. Concretely:
 *  - the engine's ONLY side effect is the injected `generate` fn
 *  - no plan step can carry an OS command
 *  - blocked command / credential strings never appear in prompts that bypass
 *    approvals (the engine has no path to them at all)
 */
function noModel(engine: OrchestratorEngine, text: string) {
  let called = false;
  const promise = engine.run({ text, category: 'FAST_LOCAL' }, {
    generate: async () => { called = true; return { model: 'x', text: 'x', timeMs: 0 }; },
  });
  return promise.then((r) => ({ r, called }));
}

describe('orchestrator security boundaries', () => {
  it('never executes tools or OS commands itself', () => {
    const eng = new OrchestratorEngine({ detected: [] });
    // A plan is pure data; there is no execution path in the package other
    // than the injected generate callback.
    const plan = selectPlan(
      { taskType: 'CODING', category: 'CODE', complexity: 'LOW', requiresVision: false, requiresCoding: true, requiresReasoning: false, requiresEmbeddings: false, requiresKnowledge: false, requiresTools: false, expectedOutputLength: 'short', urgency: false, userFiles: [], conversationContext: [], requestText: 'fix bug' },
      buildRegistry({ detected: [{ name: 'qwen3:0.6b', source: 'ollama', reachable: true, capabilities: { vision: false, embeddings: false } }] })
    );
    expect(Array.isArray(plan.steps)).toBe(true);
    expect(plan.steps.some((s) => /`|&|>|<|;|\|/.test(s.model))).toBe(false);
  });

  it('fast-path requests never reach a model (no bypass, no approval skipped)', async () => {
    const eng = new OrchestratorEngine({ detected: [{ name: 'qwen3:0.6b', source: 'ollama', reachable: true, capabilities: { vision: false, embeddings: false } }] });
    for (const text of ['what time is it?', 'what day is today?', '25 + 75', '20% of 500', 'hello']) {
      const { r, called } = await noModel(eng, text);
      expect(r.status).toBe('local');
      expect(called).toBe(false);
    }
  });

  it('the engine exposes no credential, approval, or pairing APIs', () => {
    const eng = new OrchestratorEngine({ detected: [] });
    const proto = Object.getOwnPropertyNames(Object.getPrototypeOf(eng));
    expect(proto.filter((m) => /credential|approv|pair|remote|device|shell|exec|command/.test(m))).toEqual([]);
  });

  it('plan and provenance expose no internal secrets beyond model names', () => {
    const eng = new OrchestratorEngine({ detected: [] });
    return eng.inspect({ text: 'explain something', category: 'NORMAL_AI' }).then(({ plan, provenance }) => {
      const all = JSON.stringify({ plan, provenance });
      expect(all).not.toMatch(/api[_-]?key|secret|token|password/);
    });
  });
});