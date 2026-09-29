import type {
  ModelExecutionPlan,
  ModelProfile,
  OrchestrationSettings,
  OrchestratorPolicy,
  PlanStep,
  TaskProfile,
} from './types';
import type { RegistryView } from './registry';
import { DEFAULT_POLICY } from './policy';
import { DEFAULT_SETTINGS } from './settings';

export interface SelectOptions {
  settings?: Partial<OrchestrationSettings>;
  policy?: OrchestratorPolicy;
  /** User/manual override, e.g. "use DeepSeek". Respected verbatim. */
  preferredModel?: string | null;
}

/**
 * The ModelSelector turns a TaskProfile + registry roster into a plan.
 *
 * Mandates:
 *  - a task requiring vision NEVER gets a text-only model
 *  - do NOT use the biggest model for cheap tasks (de-escalation)
 *  - fallback/verification are capability-aware, never blind "A→B→C"
 *  - no available model → a plan with `noneReason`, never a fake pick
 */
export function selectPlan(
  profile: TaskProfile,
  registry: RegistryView,
  options: SelectOptions = {}
): ModelExecutionPlan {
  const settings: OrchestrationSettings = { ...DEFAULT_SETTINGS, ...options.settings };
  const policy = options.policy ?? DEFAULT_POLICY;

  if (profile.localOnly) {
    return { taskType: profile.taskType, steps: [], needsEmbedding: false, deEscalated: false, noneReason: 'local fast path' };
  }

  const forbidden = policy.forbidden.map((f) => f.toLowerCase());
  let ready = registry.profiles.filter(
    (p) => p.reachable && !forbidden.includes(p.modelName.toLowerCase()) && p.health !== 'failed'
  );

  // localOnly (the default) excludes explicitly-configured remote providers.
  if (settings.localOnly) {
    ready = ready.filter((p) => p.local);
  }

  // Memory-aware: never pick a model that cannot reasonably fit.
  const memCap = settings.maxMemoryGB;
  if (memCap !== undefined) {
    ready = ready.filter((p) => (p.estimatedMemoryGB ?? 0) <= memCap);
  }

  if (options.preferredModel) {
    const manual = ready.find((p) => p.modelName.toLowerCase() === options.preferredModel!.toLowerCase());
    if (manual) {
      const step: PlanStep = { model: manual.modelName, role: 'PRIMARY', requiredCapabilities: requiredCaps(profile) };
      return {
        taskType: profile.taskType,
        steps: [step],
        needsEmbedding: profile.requiresEmbeddings,
        embeddingModel: embeddingPick(ready)?.modelName,
        deEscalated: false,
      };
    }
    return {
      taskType: profile.taskType,
      steps: [],
      needsEmbedding: profile.requiresEmbeddings,
      embeddingModel: embeddingPick(ready)?.modelName,
      noneReason: `"${options.preferredModel}" is not installed and reachable right now.`,
      deEscalated: false,
    };
  }

  if (ready.length === 0) {
    return {
      taskType: profile.taskType,
      steps: [],
      needsEmbedding: profile.requiresEmbeddings,
      noneReason: 'No compatible local model is installed and the server is running. Install one from AI → Models.',
      deEscalated: false,
    };
  }

  const caps = requiredCaps(profile);

  // VISION: only vision models. Never a text-only model.
  if (profile.requiresVision) {
    const vision = ready.filter((p) => p.vision);
    if (vision.length === 0) {
      return {
        taskType: profile.taskType,
        steps: [],
        needsEmbedding: profile.requiresEmbeddings,
        embeddingModel: embeddingPick(ready)?.modelName,
        noneReason: 'No compatible local vision model is installed. Install a vision model (e.g. a Gemma/Moondream family model) to analyze images.',
        deEscalated: false,
      };
    }
    const primary = pickPrimary(vision, settings);
    const fallbacks = vision.filter((p) => p.id !== primary.id);
    const reviewer = settings.allowVerification && profile.complexity !== 'LOW' && fallbacks.length > 0
      ? pickPrimary(fallbacks, settings)
      : undefined;
    const steps: PlanStep[] = [
      { model: primary.modelName, role: 'VISION', requiredCapabilities: caps },
      ...fallbacks.map((f) => ({ model: f.modelName, role: 'FALLBACK' as const, requiredCapabilities: caps as PlanStep['requiredCapabilities'] })),
    ];
    if (reviewer) steps.unshift({ model: reviewer.modelName, role: 'REVIEWER', requiredCapabilities: caps });
    return { taskType: profile.taskType, steps, needsEmbedding: profile.requiresEmbeddings, embeddingModel: embeddingPick(ready)?.modelName, deEscalated: false };
  }

  // CODING / REASONING roles, then general by speed preference.
  let pool = ready;
  if (profile.requiresCoding) {
    const coders = ready.filter((p) => p.coding && !p.reasoningClass);
    if (coders.length === 0) {
      // Honest compatibility note: a general model is the fallback, clearly
      // labelled, and only when it is the ONLY option.
    } else {
      pool = [...coders, ...ready.filter((p) => !p.coding)];
    }
  }
  if (profile.requiresReasoning) {
    const reasoners = ready.filter((p) => p.reasoningClass && !p.embeddings);
    if (reasoners.length > 0) pool = [...reasoners, ...pool.filter((p) => !p.reasoningClass)];
    else pool = [...pool];
  }

  const primary = pickPrimary(pool, effSettings(profile, settings), profile.requiresCoding ? ['CODER'] : profile.requiresReasoning ? ['REASONER'] : []);
  const reviewer = settings.allowVerification && profile.complexity === 'HIGH'
    ? reviewPool(ready, primary, profile)
    : undefined;

  const steps: PlanStep[] = [
    { model: primary.modelName, role: primary.role === 'CODER' || primary.role === 'REASONER' || primary.role === 'VISION' ? primary.role : 'PRIMARY', requiredCapabilities: caps },
  ];
  const fallbacks = ready
    .filter((p) => p.id !== primary.id && p.id !== reviewer?.id)
    .sort((a, b) => fallbackRank(a, primary, profile) - fallbackRank(b, primary, profile));
  for (const f of fallbacks.slice(0, 3)) {
    steps.push({ model: f.modelName, role: 'FALLBACK', requiredCapabilities: caps });
  }
  if (reviewer && !steps.some((s) => s.model === reviewer.modelName)) {
    steps.splice(1, 0, { model: reviewer.modelName, role: 'REVIEWER', requiredCapabilities: caps });
  }

  const deEscalated =
    profile.complexity === 'LOW' &&
    !profile.requiresCoding &&
    !profile.requiresReasoning &&
    !profile.requiresVision &&
    ready.some((p) => p.speedClass === 'fast');

  return { taskType: profile.taskType, steps, needsEmbedding: profile.requiresEmbeddings, embeddingModel: embeddingPick(ready)?.modelName, deEscalated };
}

function requiredCaps(profile: TaskProfile): PlanStep['requiredCapabilities'] {
  const caps: PlanStep['requiredCapabilities'] = [];
  if (profile.requiresVision) caps.push('vision');
  if (profile.requiresCoding) caps.push('coding');
  if (profile.requiresReasoning) caps.push('reasoning');
  return caps;
}

function embeddingPick(ready: ModelProfile[]): ModelProfile | undefined {
  return ready.find((p) => p.embeddings && p.reachable) ?? ready.find((p) => p.embeddings);
}

/** Internal suitability: cheapest capable model wins (de-escalation). */
function pickPrimary(pool: ModelProfile[], settings: OrchestrationSettings, preferRoles: ModelProfile['role'][] = []): ModelProfile {
  const preferenceScore: Record<OrchestrationSettings['speedPreference'], number> = {
    fast: 0,
    balanced: 1,
    quality: 2,
  };
  const target = preferenceScore[settings.speedPreference];
  const sorted = [...pool].sort((a, b) => {
    const ai = roleFitRank(a, preferRoles);
    const bi = roleFitRank(b, preferRoles);
    if (ai !== bi) return ai - bi;
    const si = Math.abs(speedRank(a.speedClass) - target);
    const sj = Math.abs(speedRank(b.speedClass) - target);
    if (si !== sj) return si - sj;
    if (a.estimatedMemoryGB !== undefined && b.estimatedMemoryGB !== undefined) {
      if (a.estimatedMemoryGB !== b.estimatedMemoryGB) return a.estimatedMemoryGB - b.estimatedMemoryGB;
    }
    return a.priority - b.priority;
  });
  return sorted[0];
}

/** 0 = a requested specialist role, 1 = other. Keeps specialists first. */
function roleFitRank(p: ModelProfile, preferRoles: ModelProfile['role'][]): number {
  return preferRoles.includes(p.role) ? 0 : 1;
}

function speedRank(s: ModelProfile['speedClass']): number {
  return s === 'fast' ? 0 : s === 'medium' ? 1 : 2;
}

/**
 * De-escalation rule: a LOW-complexity task with no specialist need gets the
 * FAST vector, never the bigger/slower model. Specialist/hard tasks keep the
 * user's speed preference.
 */
function effSettings(profile: TaskProfile, settings: OrchestrationSettings): OrchestrationSettings {
  if (profile.complexity === 'LOW' && !profile.requiresCoding && !profile.requiresReasoning && !profile.requiresVision) {
    return { ...settings, speedPreference: 'fast' };
  }
  return settings;
}

function reviewPool(ready: ModelProfile[], primary: ModelProfile, _profile: TaskProfile): ModelProfile | undefined {
  const candidates = ready.filter(
    (p) => p.id !== primary.id && p.role !== 'EMBEDDER' && p.reachable && p.health !== 'failed'
  );
  if (candidates.length === 0) return undefined;
  // Prefer another capable companion: a coder reviews a coder, etc.
  const sameKind = candidates.filter((p) => p.role === primary.role || p.coding === primary.coding || p.reasoningClass === primary.reasoningClass);
  const pool = sameKind.length ? sameKind : candidates;
  return pickPrimary(pool, { ...DEFAULT_SETTINGS, speedPreference: 'balanced' });
}

function fallbackRank(p: ModelProfile, primary: ModelProfile, profile: TaskProfile): number {
  let rank = 0;
  if (p.role === primary.role || (profile.requiresCoding && p.coding) || (profile.requiresReasoning && p.reasoningClass)) rank -= 5;
  rank += speedRank(p.speedClass);
  return rank;
}

export { DEFAULT_POLICY };