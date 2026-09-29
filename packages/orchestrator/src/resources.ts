import type { HardwareProfile, ModelProfile, ResourceState } from './types';

/**
 * Hardware capability detection. Uses only os.* (always available) and, where
 * present, a best-effort nvidia-smi read for VRAM. Every field is honest: if
 * a GPU/VRAM value cannot be measured it stays undefined rather than guessed.
 */
export async function probeHardware(): Promise<HardwareProfile> {
  const os = await import('os');
  const cpus = os.cpus();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const ramGB = round(totalMem / 1024 ** 3);
  const ramUsedRatio = totalMem > 0 ? clamp((totalMem - freeMem) / totalMem) : 0;

  const gpu = await probeGpu().catch(() => undefined);

  let diskFreeGB: number | undefined;
  try {
    const st = await import('fs').then((fs) => fs.promises.statfs('/'));
    if (typeof st.bavail === 'number') {
      diskFreeGB = round((st.bavail * st.bsize) / 1024 ** 3);
    }
  } catch {
    diskFreeGB = undefined;
  }

  return {
    os: `${os.platform()} ${os.release()}`,
    cpu: cpus[0]?.model ?? 'unknown CPU',
    cpus: cpus.length,
    ramGB,
    gpu: gpu?.name,
    vramGB: gpu?.vramGB,
    diskFreeGB,
    ramUsedRatio,
  };
}

export interface LoadCheck {
  canLoad: boolean;
  reason?: string;
  /** Models the resource manager would unload to make room, if any. */
  unloadCandidates: string[];
}

/**
 * Decides whether loading a model is safe given RAM and currently loaded
 * models. Active (in-request) models are ALWAYS protected.
 */
export function canLoadModel(
  profile: ModelProfile | undefined,
  loaded: ModelProfile[],
  hw: HardwareProfile,
  activeModels: string[],
  maxMemoryGB?: number
): LoadCheck {
  if (!profile) return { canLoad: false, reason: 'model is not installed', unloadCandidates: [] };
  if (!profile.reachable) return { canLoad: false, reason: `model is not reachable: ${profile.detail ?? 'server offline'}`, unloadCandidates: [] };

  const mem = profile.estimatedMemoryGB ?? 1;
  if (maxMemoryGB !== undefined && mem > maxMemoryGB) {
    return { canLoad: false, reason: `${mem} GB exceeds the configured ${maxMemoryGB} GB limit`, unloadCandidates: [] };
  }

  const cap = hw.ramGB;
  const used = hw.ramUsedRatio * cap;
  const currentLoad = loaded.reduce((sum, m) => sum + (m.estimatedMemoryGB ?? 1), 0);
  const projected = used + currentLoad + mem;

  if (projected <= cap * 0.9) return { canLoad: true, unloadCandidates: [] };

  // Try to unload cold (not active) loaded models to make room.
  const unloadCandidates = loaded
    .filter((m) => !activeModels.includes(m.modelName))
    .sort((a, b) => (a.lastUsed ?? 0) - (b.lastUsed ?? 0))
    .map((m) => m.modelName);

  const freed = unloadCandidates.reduce((sum, name) => sum + (loaded.find((m) => m.modelName === name)?.estimatedMemoryGB ?? 1), 0);
  if (used + currentLoad + mem - freed <= cap * 0.9) {
    return { canLoad: true, unloadCandidates };
  }
  return {
    canLoad: false,
    reason: `not enough memory (need ${round(mem)} GB; only ${round(Math.max(0, cap * 0.9 - used - currentLoad + freed))} GB after unloading cold models)`,
    unloadCandidates,
  };
}

/**
 * Builds a resource snapshot (RAM, active load, warnings) for the UI, driven by
 * a real os.freemem probe injected by the caller (keeps this import).
 */
export function resourceState(hw: HardwareProfile | null, loaded: ModelProfile[], freeMemGB?: number): ResourceState {
  const totalRAMGB = hw?.ramGB ?? (freeMemGB !== undefined ? clamp(Math.round((freeMemGB ?? 0) + 4)) : 0);
  const activeLoadGB = round(loaded.reduce((s, m) => s + (m.estimatedMemoryGB ?? 1), 0));
  const ramUsedRatio = hw?.ramUsedRatio ?? (freeMemGB !== undefined ? 0 : 0.5);
  const usableRAMGB = totalRAMGB > 0 ? round(totalRAMGB * (1 - ramUsedRatio)) : null;
  const warning = usableRAMGB !== null && activeLoadGB > usableRAMGB ? 'Active models exceed free RAM — consider unloading' : undefined;
  return { totalRAMGB, freeRAMGB: freeMemGB ?? null, ramUsedRatio, usableRAMGB, activeLoadGB, modelCount: loaded.length, warning };
}

async function probeGpu(): Promise<{ name: string; vramGB?: number } | undefined> {
  const cp = await import('child_process');
  const { execFile } = cp;
  return new Promise((resolve) => {
    execFile(
      'nvidia-smi',
      ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
      { timeout: 4000 },
      (err, stdout) => {
        if (err || !stdout) return resolve(undefined);
        const line = stdout.split('\n').find((l) => l.trim().length > 0);
        if (!line) return resolve(undefined);
        const [name, total] = line.split(',').map((s) => s.trim());
        const mb = parseInt(total ?? '', 10);
        return resolve({ name, vramGB: Number.isFinite(mb) ? round(mb / 1024) : undefined });
      }
    );
  });
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

function clamp(n: number): number {
  return Math.max(0, Math.min(1, n));
}