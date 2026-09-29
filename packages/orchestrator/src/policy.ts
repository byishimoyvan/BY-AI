import type { DetectedModel, OrchestratorDecision, OrchestratorPolicy, ProvenanceStep, TaskCategory } from './types';

export const DEFAULT_POLICY: OrchestratorPolicy = {
  version: 1,
  categoryDefaults: {},
  forbidden: [],
};

/** The honest default policy: no hardcoded favorites, nothing forbidden. */
export function defaultPolicy(): OrchestratorPolicy {
  return { version: 1, categoryDefaults: {}, forbidden: [] };
}

export interface DecideOptions {
  policy?: OrchestratorPolicy;
  /** The user's/CLI's explicitly selected model (e.g. `byai model select`). */
  selected?: string | null;
}

/**
 * Chooses a model for one task. The decision is deterministic and fully
 * recorded: every filter that runs is appended to `provenance`, so a caller
 * (CLI, desktop panel) can always explain WHY a model was chosen.
 *
 * Resolution order:
 *  1. eligible = reachable, not forbidden, and inside the allowlist when one is set
 *  2. policy.categoryDefaults[category]  → reason 'category-preference'
 *  3. explicitly selected model          → reason 'selected-model'
 *  4. first eligible (insertion order)   → reason 'first-available'
 *  5. nothing                            → reason 'none-available'
 */
export function decide(
  requestText: string,
  category: TaskCategory,
  detected: DetectedModel[],
  options: DecideOptions = {}
): OrchestratorDecision {
  const policy = options.policy ?? DEFAULT_POLICY;
  const provenance: ProvenanceStep[] = [
    { step: 'category', detail: String(category) },
    { step: 'detected', detail: detected.length === 0 ? 'none' : detected.map((m) => m.name).join(', ') },
  ];

  const eligible = detected.filter((m) => {
    const allowed = !policy.forbidden.includes(m.name.toLowerCase());
    const inAllow = !policy.allowlist || policy.allowlist.includes(m.name.toLowerCase());
    const ok = m.reachable && allowed && inAllow;
    if (!ok && m.reachable) {
      provenance.push({
        step: 'filtered',
        detail: `${m.name} reachable but ${!allowed ? 'forbidden' : 'outside allowlist'}`,
      });
    }
    return ok;
  });
  provenance.push({ step: 'eligible', detail: eligible.length === 0 ? 'none' : eligible.map((m) => m.name).join(', ') });

  const desired = policy.categoryDefaults[category]?.toLowerCase();
  if (desired) {
    const match = eligible.find((m) => m.name.toLowerCase() === desired);
    if (match) {
      provenance.push({ step: 'category-preference', detail: match.name });
      return finish(requestText, category, policy, match, 'category-preference', provenance);
    }
    provenance.push({ step: 'category-preference', detail: `${desired} preferred but not eligible, skipped` });
  }

  if (options.selected) {
    const selected = eligible.find((m) => m.name.toLowerCase() === options.selected!.toLowerCase());
    if (selected) {
      provenance.push({ step: 'selected-model', detail: selected.name });
      return finish(requestText, category, policy, selected, 'selected-model', provenance);
    }
    provenance.push({ step: 'selected-model', detail: `${options.selected} selected but not eligible, skipped` });
  }

  if (eligible.length > 0) {
    provenance.push({ step: 'first-available', detail: eligible[0].name });
    return finish(requestText, category, policy, eligible[0], 'first-available', provenance);
  }

  provenance.push({ step: 'none', detail: 'no reachable, permitted model on this machine' });
  return {
    requestText,
    category,
    chosen: null,
    reason: 'none-available',
    modelSource: 'none',
    eligible: [],
    provenance,
    policyVersion: policy.version,
  };
}

function finish(
  requestText: string,
  category: TaskCategory,
  policy: OrchestratorPolicy,
  chosen: DetectedModel,
  reason: OrchestratorDecision['reason'],
  provenance: ProvenanceStep[]
): OrchestratorDecision {
  return {
    requestText,
    category,
    chosen: chosen.name,
    reason,
    modelSource: chosen.source,
    eligible: provenance
      .filter((p) => p.step === 'eligible')
      .flatMap((p) =>
        p.detail === 'none' ? [] : p.detail.split(', ').map((s) => s.trim())
      ),
    provenance,
    policyVersion: policy.version,
  };
}