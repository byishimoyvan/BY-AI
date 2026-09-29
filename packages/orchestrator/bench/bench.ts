import { detectModels } from '../src/detect';
import { classifyRequest } from '../src/classify';
import { selectPlan } from '../src/select';
import { evaluateResponse } from '../src/evaluate';
import { composeResponse } from '../src/composer';
import { budgetContext } from '../src/context';
import { buildRegistry } from '../src/registry';
import { OrchestratorEngine } from '../src/engine';
import { DEFAULT_SETTINGS } from '../src/settings';
import type { DetectedModel } from '../src/types';

function model(name: string): DetectedModel {
  return { name, capabilities: { vision: false, embeddings: false }, reachable: true, source: 'ollama' };
}

const MODELS: DetectedModel[] = [
  model('qwen2.5:0.5b'),
  model('qwen2.5:1.5b'),
  model('llama3.2:3b'),
  { ...model('llava:7b'), capabilities: { vision: true, embeddings: false } },
  { ...model('mxbai-embed-large'), capabilities: { vision: false, embeddings: true } },
];

void (async () => {
  const probeT0 = performance.now();
  for (let i = 0; i < 100; i++) {
    await detectModels({
      ollama: async () => ({
        serverRunning: true,
        models: MODELS.map((m) => ({ name: m.name, vision: m.capabilities.vision, embeddings: m.capabilities.embeddings })),
      }),
      catalog: () => ({ vision: false, embeddings: false }),
      selected: () => 'llama3.2:3b',
    });
  }
  const probeMs = (performance.now() - probeT0) / 100;

  const registry = buildRegistry({ detected: MODELS });
  const engine = new OrchestratorEngine({ detected: MODELS });

  const vProfile = { ...classifyRequest({ text: 'describe this image', category: 'NORMAL_AI' }), requiresVision: true };
  const generalProfile = classifyRequest({ text: 'explain a database index please analyze it carefully', category: 'NORMAL_AI' });
  const plan = selectPlan(generalProfile, registry, { settings: DEFAULT_SETTINGS });
  const visionPlan = selectPlan(vProfile, registry, { settings: DEFAULT_SETTINGS });

  console.log('orchestrator bench (Phase 74 multi-model engine)');
  console.log('---------------------------------------------------');

  console.log(`detectModels (server probe)               ${fmt(probeMs)}   (100 runs, remote call)`);

  const N = 50_000;
  const nTot = (p: number) => p / N;
  let t0 = performance.now();
  for (let i = 0; i < N; i++) buildRegistry({ detected: MODELS });
  console.log(`buildRegistry (roles/capabilities)        ${fmt(nTot(performance.now() - t0))}  (${N} runs, 5 models)`);

  t0 = performance.now();
  for (let i = 0; i < N; i++) classifyRequest({ text: 'extract the numbers from this invoice and total them', category: 'ANALYSIS' as never });
  console.log(`classifyRequest (task + complexity)       ${fmt(nTot(performance.now() - t0))}  (${N} runs)`);

  t0 = performance.now();
  for (let i = 0; i < N; i++) selectPlan(generalProfile, registry, { settings: DEFAULT_SETTINGS });
  console.log(`selectPlan (capability-aware plan)        ${fmt(nTot(performance.now() - t0))}  (${N} runs)`);

  t0 = performance.now();
  for (let i = 0; i < N; i++) selectPlan(vProfile, registry, { settings: DEFAULT_SETTINGS });
  console.log(`selectPlan (vision-routed plan)           ${fmt(nTot(performance.now() - t0))}  (${N} runs)`);

  const attempt = {
    model: 'qwen2.5:0.5b',
    role: 'PRIMARY' as const,
    text: 'This is a complete and usable answer for the user.',
    timeMs: 5,
    evaluation: evaluateResponse('This is a complete and usable answer for the user.'),
  };
  t0 = performance.now();
  for (let i = 0; i < N; i++) evaluateResponse('This is a complete and usable answer for the user.');
  console.log(`evaluateResponse (confidence)            ${fmt(nTot(performance.now() - t0))}  (${N} runs)`);

  t0 = performance.now();
  for (let i = 0; i < N; i++) composeResponse({ requestText: 'x', attempts: [attempt], finalConfidence: 'MEDIUM' });
  console.log(`composeResponse (best-confidence merge)  ${fmt(nTot(performance.now() - t0))}  (${N} runs)`);

  const ctxMessages = [
    { role: 'system', content: 'system instruction for context budgeting' },
    { role: 'user', content: 'one' },
    { role: 'assistant', content: 'two' },
    { role: 'user', content: 'three' },
  ];
  t0 = performance.now();
  for (let i = 0; i < N; i++) budgetContext(ctxMessages, 1000);
  console.log(`budgetContext (window management)         ${fmt(nTot(performance.now() - t0))}  (${N} runs)`);

  const inspectN = 10_000;
  t0 = performance.now();
  for (let i = 0; i < inspectN; i++) await engine.inspect({ text: 'explain a database index', category: 'NORMAL_AI' }, {});
  console.log(`engine.inspect (full decision chain)      ${fmt((performance.now() - t0) / inspectN)}   (${inspectN} async runs)`);

  console.log();
  console.log(`Plan sanity: primary=${plan.steps[0]?.model ?? 'none'}  vision=${visionPlan.steps[0]?.model ?? 'no-vision-model'}`);
})();

function fmt(ms: number): string {
  return ms >= 1 ? `${ms.toFixed(2)} ms` : `${(ms * 1000).toFixed(1)} µs`;
}