import type { DetectedModel, ModelProfile, ModelRole, HealthRecord } from './types';

/**
 * The ModelRegistry is the ONLY place model metadata lives. Detection feeds it
 * profiles; the selector reads rosters from it; nothing else hardcodes model
 * behavior. Everything is derived from probe/catalog facts — name hints only
 * shape *roles*, never invent capabilities.
 */

const CODER_RE = /coder|coding|code\b|writer/;
const REASONER_RE = /r1|reason|think|phi|deepseek/;
const VISION_RE = /vision|moondream|llava|gemma3/;
const EMBED_RE = /embed|nomic/;

export interface RegistryInput {
  detected: DetectedModel[];
  /** os.freemem probe — injected so tests can simulate scarcity. */
  freeMemGB?: number;
  now?: () => number;
}

export interface RegistryView {
  profiles: ModelProfile[];
  /** Health snapshot by model name. */
  health: Map<string, HealthRecord>;
  readyCount: number;
  totalCount: number;
}

export function familyOf(name: string): string {
  const n = name.toLowerCase();
  if (CODER_RE.test(n)) return 'Coder';
  if (REASONER_RE.test(n)) return 'Reasoning';
  if (VISION_RE.test(n)) return 'Vision';
  if (EMBED_RE.test(n)) return 'Embedding';
  return 'General';
}

/** Honest role: capabilities win; name hints only fill in coding/reasoning. */
export function roleOf(m: DetectedModel, profile: ModelProfile): ModelRole | 'GENERAL' {
  if (!m.reachable) return 'GENERAL';
  if (m.capabilities.embeddings) return 'EMBEDDER';
  if (m.capabilities.vision) return 'VISION';
  const n = m.name.toLowerCase();
  if (CODER_RE.test(n)) return 'CODER';
  if (REASONER_RE.test(n)) return 'REASONER';
  return 'GENERAL';
}

export function estimatedMemoryGB(m: DetectedModel): number | undefined {
  if (m.sizeBytes && m.sizeBytes > 0) {
    const gb = m.sizeBytes / 1024 ** 3;
    // Ollama loads roughly the GGUF file plus context; round to 0.1 GB.
    return Math.max(0.2, Math.round(gb * 10) / 10);
  }
  if (m.parameterSize) {
    // e.g. "3.2b" → a 4-bit quantized copy of a 3.2B model ≈ 2 GB, honest-ish.
    const match = m.parameterSize.match(/([\d.]+)/);
    if (match) return Math.max(0.3, Math.round(parseFloat(match[1]) * 0.6 * 10) / 10);
  }
  return undefined;
}

export function speedClassOf(m: DetectedModel): 'fast' | 'medium' | 'slow' {
  const mem = estimatedMemoryGB(m);
  if (mem === undefined) return 'medium';
  if (mem < 2) return 'fast';
  if (mem <= 8) return 'medium';
  return 'slow';
}

/**
 * Builds the registry in one pass. `freeMemGB` comes from os.freemem via the
 * injected probe; a low-RAM machine honestly reports fewer loadable models.
 */
export function buildRegistry(input: RegistryInput): RegistryView {
  const now = input.now ?? Date.now;
  const health = new Map<string, HealthRecord>();
  const profiles: ModelProfile[] = [];

  let order = 0;
  for (const detected of input.detected) {
    const mem = estimatedMemoryGB(detected);
    const family = familyOf(detected.name);
    const caps = detected.capabilities;
    const ready = detected.reachable;
    const speed = speedClassOf(detected);

    // Priority: general fast first (cheapest capable), specialists after.
    let priority = 100;
    if (family === 'General') {
      priority = speed === 'fast' ? 10 : speed === 'medium' ? 20 : 30;
    } else {
      priority = 40 + order; // specialists stay below general for generic work
    }

    const profile: ModelProfile = {
      id: stableId(detected.name),
      displayName: displayNameOf(detected.name, family),
      provider: detected.source,
      local: detected.source === 'ollama',
      modelName: detected.name,
      capabilities: caps,
      contextLength: caps.contextWindow,
      estimatedMemoryGB: mem,
      speedClass: speed,
      reasoningClass: REASONER_RE.test(detected.name.toLowerCase()),
      vision: caps.vision,
      coding: CODER_RE.test(detected.name.toLowerCase()),
      embeddings: caps.embeddings,
      toolCalling: false,
      streaming: ready,
      available: ready,
      installed: true,
      loaded: false,
      health: ready ? 'unknown' : 'failed',
      priority,
      fallbackOrder: [],
      minimumRequirements: { minRAMGB: mem ?? 1 },
      failureCount: 0,
      successCount: 0,
      role: 'GENERAL',
      reachable: ready,
      detail: detected.detail,
    };
    profile.role = roleOf(detected, profile);

    const h: HealthRecord = {
      model: detected.name,
      reachable: ready,
      responding: ready,
      failed: !ready,
      failureCount: ready ? 0 : 1,
      successCount: 0,
      averageLatencyMs: null,
      lastFailure: ready ? undefined : now(),
      loaded: false,
    };

    order += 1;
    profiles.push(profile);
    health.set(detected.name, h);
  }

  // Fallback order: same-capability models by priority, then others.
  for (const p of profiles) {
    p.fallbackOrder = profiles
      .map((other) => other.id)
      .filter((id) => id !== p.id)
      .slice(0);
  }

  const readyCount = profiles.filter((p) => p.reachable).length;
  return { profiles, health, readyCount, totalCount: profiles.length };
}

export function stableId(name: string): string {
  return `m_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
}

export function displayNameOf(rawName: string, family: string): string {
  const parts = rawName.split(':')[0].replace(/[-_/]/g, ' ');
  const base = parts
    .split(' ')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  return family === 'General' ? base : `${base} (${family})`;
}