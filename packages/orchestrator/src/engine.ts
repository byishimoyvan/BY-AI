import { buildRegistry, type RegistryView } from './registry';
import { classifyRequest, type ClassifyInput } from './classify';
import { selectPlan } from './select';
import { evaluateResponse } from './evaluate';
import { mergeSettings } from './settings';
import { composeResponse } from './composer';
import { budgetContext } from './context';
import { ModelHealthService } from './health';
import { DEFAULT_POLICY } from './policy';
import type {
  AttachedFileInfo,
  ExecutionAttempt,
  GenerationResult,
  OrchestratedResult,
  OrchestrationSettings,
  OrchestratorPolicy,
  ProvenanceStep,
  TaskProfile,
} from './types';

export interface GenerateCall {
  (
    model: string,
    prompt: string,
    opts: { signal?: AbortSignal; timeoutMs: number; onDelta?: (chunk: string) => void }
  ): Promise<GenerationResult>;
}

export interface RunOptions {
  /** Manual override ("use DeepSeek"). Respected; missing/unreachable is honest. */
  preferredModel?: string | null;
  settings?: Partial<OrchestrationSettings>;
  policy?: OrchestratorPolicy;
  generate?: GenerateCall;
  onDelta?: (chunk: string) => void;
  signal?: AbortSignal;
  live?: { baseUrl?: string }; // kept for adapters; declared for future streaming
}

export interface EngineRequest extends ClassifyInput {}

/**
 * The OrchestratorEngine executes the pipeline end to end:
 *  classify → select → execute → evaluate → fallback/retry → verify → compose.
 *
 * Bounding guarantees (never an endless loop):
 *  - at most `settings.maxAttempts` generations
 *  - a hard `settings.deadlineMs` wall-clock deadline across the whole run
 *  - FAST_LOCAL requests return immediately WITHOUT any model call
 *  - the generation function is injected; the engine never touches the OS
 *    directly, so no model can ever exceed the existing approval/security layer.
 */
export class OrchestratorEngine {
  readonly registry: RegistryView;
  readonly health: ModelHealthService;
  private readonly settings: OrchestrationSettings;
  private readonly policy: OrchestratorPolicy;
  private readonly generate: GenerateCall;

  constructor(options: {
    detected?: Parameters<typeof buildRegistry>[0]['detected'];
    registry?: RegistryView;
    settings?: Partial<OrchestrationSettings>;
    policy?: OrchestratorPolicy;
    /** Required for real runs; tests inject fakes. */
    generate?: GenerateCall;
  }) {
    this.settings = mergeSettings(options.settings);
    this.policy = options.policy ?? DEFAULT_POLICY;
    this.registry = options.registry ?? buildRegistry({ detected: options.detected ?? [] });
    this.health = new ModelHealthService();
    this.health.seed(this.registry.health.values());
    this.generate =
      options.generate ??
      (async () => ({ model: '', text: '', timeMs: 0, error: 'no generation provider injected' }));
  }

  /**
   * Classifies + plans WITHOUT executing anything. Used by UIs to preview the
   * decision (Local AI panel, CLI `model orchestrate`) with zero model cost.
   */
  async inspect(req: EngineRequest, options: Pick<RunOptions, 'preferredModel' | 'settings' | 'policy'> = {}): Promise<InspectResult> {
    const profile = classifyRequest(req);
    const settings = mergeSettings({ ...this.settings, ...options.settings });
    const plan = selectPlan(profile, this.registry, {
      settings,
      policy: options.policy ?? this.policy,
      preferredModel: options.preferredModel ?? null,
    });
    const provenance: ProvenanceStep[] = [
      { step: 'category', detail: profile.category },
      { step: 'task-type', detail: profile.taskType },
      { step: 'complexity', detail: profile.complexity },
      { step: 'capabilities', detail: capsOf(profile) },
      { step: 'registry', detail: this.registry.readyCount === 0 ? 'none reachable' : this.registry.profiles.filter((p) => p.reachable).map((p) => p.modelName).join(', ') },
    ];
    for (const step of plan.steps) {
      provenance.push({ step: `plan.${step.role.toLowerCase()}`, detail: step.model });
    }
    if (plan.noneReason) provenance.push({ step: 'none', detail: plan.noneReason });
    return { profile, plan, provenance };
  }

  /** Runs the full pipeline with the real bounding guarantees. */
  async run(req: EngineRequest, options: RunOptions = {}): Promise<OrchestratedResult> {
    const merged: OrchestrationSettings = { ...this.settings, ...options.settings };
    const gen = options.generate ?? this.generate;
    const t0 = performance.now();
    const deadlineAt = t0 + merged.deadlineMs;

    const { profile, plan, provenance } = await this.inspect(req, {
      preferredModel: options.preferredModel,
      settings: merged,
      policy: options.policy,
    });

    // 1. Never touch a model for a request the router answered locally.
    if (profile.localOnly || profile.category === 'FAST_LOCAL') {
      return {
        requestText: req.text,
        status: 'local',
        answer: null,
        usedModels: [],
        finalConfidence: null,
        attempts: [],
        plan,
        provenance: [...provenance, { step: 'local', detail: 'answered by the local deterministic handler (Phase 72); no model loaded' }],
        deEscalated: false,
      };
    }

    // 2. No usable plan (vision gap, nothing installed, manual override missing).
    if (plan.steps.length === 0) {
      return {
        requestText: req.text,
        status: 'none',
        answer: null,
        usedModels: [],
        finalConfidence: null,
        attempts: [],
        plan,
        provenance,
        userNotice: plan.noneReason ?? 'No compatible local model is available right now.',
        deEscalated: plan.deEscalated,
      };
    }

    // 3. Execute with bounded attempts and a hard deadline.
    const contextMessages = contextFor(req);
    const signal = options.signal;
    let attempts: ExecutionAttempt[] = [];
    let usedModels: string[] = [];
    let best: ExecutionAttempt | undefined;
    let stop = false;

    const candidates = merged.allowFallback ? plan.steps.map((s) => s.model) : [plan.steps[0]!.model];
    const seen = new Set<string>();

    for (const model of candidates) {
      if (stop) break;
      if (attempts.length >= merged.maxAttempts) {
        provenance.push({ step: 'bound', detail: `maximum attempts (${merged.maxAttempts}) reached` });
        break;
      }
      if (performance.now() >= deadlineAt) {
        provenance.push({ step: 'bound', detail: 'hard deadline reached' });
        break;
      }
      if (seen.has(model)) continue;
      seen.add(model);

      const role = plan.steps.find((s) => s.model === model)?.role ?? 'FALLBACK';
      const prof = this.registry.profiles.find((p) => p.modelName === model);
      const isLocal = prof ? prof.local : true;
      const allowed = merged.localOnly ? isLocal : isLocal || model.startsWith('ollama');
      if (!allowed) {
        provenance.push({ step: 'blocked', detail: `${model} is not local; localOnly is enforced` });
        continue;
      }

      provenance.push({ step: `try`, detail: `${model} (${role})` });
      const remaining = Math.max(5_000, deadlineAt - performance.now());
      const result = await runOne(model, promptFor(profile, contextMessages), gen, {
        timeoutMs: Math.min(remaining, 120_000),
        signal,
        onDelta: options.onDelta,
      });

      const evaluation = evaluateResponse(result.text, {
        expectedOutputLength: profile.expectedOutputLength,
        timedOut: result.timedOut,
        cancelled: result.cancelled,
      });
      this.health.recordResult(model, evaluation.confidence !== 'FAILED', result.timeMs, result.error);
      const attempt: ExecutionAttempt = {
        model,
        role,
        evaluation,
        timeMs: result.timeMs,
        text: result.text,
      };
      attempts.push(attempt);
      if (!usedModels.includes(model)) usedModels.push(model);

      if (result.cancelled || result.timedOut) {
        provenance.push({ step: result.cancelled ? 'cancelled' : 'timeout', detail: `${model}` });
        if (result.cancelled) stop = true;
        continue;
      }

      if (evaluation.confidence === 'HIGH' || evaluation.confidence === 'MEDIUM') {
        if (!best || rankOf(evaluation.confidence) > rankOf(best.evaluation.confidence)) best = attempt;
        stop = true; // good enough — do not keep burning models
        provenance.push({ step: 'accepted', detail: `${model} (${evaluation.confidence})` });
      } else {
        provenance.push({ step: 'evaluated', detail: `${model} → ${evaluation.confidence} (${evaluation.kind})` });
        if (!best || (evaluation.confidence !== 'FAILED' && rankOf(evaluation.confidence) > rankOf(best.evaluation.confidence))) best = attempt;
      }
    }

    // 4. Weak answer on a hard task? Reviewer re-checks (capability-aware).
    if (
      best &&
      merged.allowVerification &&
      plan.steps.some((s) => s.role === 'REVIEWER') &&
      attempts.length < merged.maxAttempts &&
      (best.evaluation.confidence === 'LOW' || best.evaluation.confidence === 'FAILED')
    ) {
      const reviewer = plan.steps.find((s) => s.role === 'REVIEWER');
      if (reviewer && !seen.has(reviewer.model)) {
        ignoredSeen(seen, reviewer.model);
        provenance.push({ step: 'reviewer', detail: reviewer.model });
        const remaining = Math.max(5_000, deadlineAt - performance.now());
        const result = await runOne(reviewer.model, promptFor(profile, contextMessages), gen, {
          timeoutMs: Math.min(remaining, 120_000),
          signal,
          onDelta: options.onDelta,
        });
        const evaluation = evaluateResponse(result.text, {
          expectedOutputLength: profile.expectedOutputLength,
          timedOut: result.timedOut,
          cancelled: result.cancelled,
        });
        this.health.recordResult(reviewer.model, evaluation.confidence !== 'FAILED', result.timeMs, result.error);
        const attempt: ExecutionAttempt = {
          model: reviewer.model,
          role: 'REVIEWER',
          evaluation,
          timeMs: result.timeMs,
          text: result.text,
        };
        attempts.push(attempt);
        if (!usedModels.includes(reviewer.model)) usedModels.push(reviewer.model);
        if ((evaluation.confidence === 'HIGH' || evaluation.confidence === 'MEDIUM') && rankOf(evaluation.confidence) > rankOf(best.evaluation.confidence)) {
          best = attempt;
        }
      }
    }

    // 5. Compose one answer; never reveal internal switching flows to the user.
    const composed = composeResponse({ requestText: req.text, attempts, finalConfidence: best?.evaluation.confidence ?? null });
    provenance.push({ step: 'composed', detail: `${attempts.length} attempt(s), best=${best?.model ?? 'none'}` });

    return {
      requestText: req.text,
      status: best ? (portray(best) === 'success' ? 'success' : 'failed') : 'failed',
      answer: best ? composed.answer : null,
      usedModels,
      finalConfidence: best?.evaluation.confidence ?? null,
      attempts,
      plan,
      provenance,
      userNotice: composed.note,
      deEscalated: plan.deEscalated,
    };
  }

  /** Unified decision preview: classification + plan + decision provenance. */
  async decideText(text: string, options?: { preferredModel?: string | null }): Promise<InspectResult> {
    return this.inspect({ text, category: 'NORMAL_AI' }, { preferredModel: options?.preferredModel ?? null });
  }
}

export type InspectResult = {
  profile: TaskProfile;
  plan: ReturnType<typeof selectPlan>;
  provenance: ProvenanceStep[];
};

async function runOne(
  model: string,
  prompt: string,
  gen: GenerateCall,
  opts: { timeoutMs: number; signal?: AbortSignal; onDelta?: (chunk: string) => void }
): Promise<GenerationResult> {
  try {
    return await gen(model, prompt, opts);
  } catch (err) {
    return {
      model,
      text: '',
      timeMs: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function promptFor(profile: TaskProfile, contextMessages: Array<{ role: string; content: string; images?: string[] }>): string {
  // Context-model safety: budget against a conservative window (≈2048 tokens for
  // small local models; callers with a known context length pass it in future).
  const budget = budgetContext(contextMessages, 8192);
  const lines = [`You are BY AI's local assistant. Task: ${profile.taskType}.`];
  if (profile.requiresCoding) lines.push('The user wants code help; return correct, concise code with a short explanation.');
  if (profile.requiresVision) lines.push('A local vision model will provide the image context.');
  if (profile.userFiles.length) lines.push(`Attached files: ${profile.userFiles.join(', ')}. Only use actual file content; never invent quotes or page numbers.`);
  if (budget.droppedCount > 0) lines.push(budget.messages.find((m) => m.role === 'user')?.content ?? '');
  dictPush(lines, budget.messages);
  return lines.join('\n');
}

function contextFor(req: EngineRequest): Array<{ role: string; content: string; images?: string[] }> {
  const context: Array<{ role: string; content: string; images?: string[] }> = [];
  for (const c of req.conversationContext ?? []) context.push({ role: 'user', content: c });
  context.push({ role: 'user', content: req.text });
  return context;
}

function dictPush(lines: string[], messages: Array<{ role: string; content: string }>): void {
  for (const m of messages) {
    if (m.role !== 'system') lines.push(m.content);
  }
}

function capsOf(profile: TaskProfile): string {
  const out: string[] = [];
  if (profile.requiresVision) out.push('vision');
  if (profile.requiresCoding) out.push('coding');
  if (profile.requiresReasoning) out.push('reasoning');
  if (profile.requiresEmbeddings) out.push('embeddings');
  return out.length ? out.join(',') : 'none';
}

function rankOf(c: ExecutionAttempt['evaluation']['confidence']): number {
  return c === 'HIGH' ? 3 : c === 'MEDIUM' ? 2 : c === 'LOW' ? 1 : 0;
}

function portray(a: ExecutionAttempt): 'success' | 'failed' {
  return a.evaluation.confidence === 'HIGH' || a.evaluation.confidence === 'MEDIUM' ? 'success' : 'failed';
}

function ignoredSeen(seen: Set<string>, name: string): void {
  seen.add(name);
}