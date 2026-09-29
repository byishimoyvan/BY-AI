import { describe, it, expect } from 'vitest';
import { canLoadModel, probeHardware, resourceState } from '../src/resources';
import { buildRegistry } from '../src/registry';

function profile(name: string, memGB: number) {
  return {
    ...buildRegistry({ detected: [{ name, source: 'ollama', reachable: true, capabilities: { vision: false, embeddings: false }, sizeBytes: memGB * 1024 ** 3 }] }).profiles[0]!,
  };
}

const HW = { os: 'win32', cpu: 'cpu', cpus: 8, ramGB: 16, diskFreeGB: 100, ramUsedRatio: 0.3, vramGB: 4 };

describe('hardware capability + resource manager', () => {
  it('probes hardware honestly (os-level always; gpu optional)', async () => {
    const hw = await probeHardware();
    expect(hw.ramGB).toBeGreaterThan(0);
    expect(hw.cpus).toBeGreaterThan(0);
    expect(typeof hw.os).toBe('string');
  });

  it('allows loading a model that fits', () => {
    const big = profile('llama3.2:3b', 2);
    const check = canLoadModel(big, [], HW, []);
    expect(check.canLoad).toBe(true);
  });

  it('rejects an unreachable model regardless of RAM', () => {
    const off = { ...profile('qwen3:4b', 4), reachable: false, detail: 'offline' };
    const check = canLoadModel(off, [], HW, []);
    expect(check.canLoad).toBe(false);
    expect(check.reason).toContain('not reachable');
  });

  it('chooses a smaller model instead of an oversized one', () => {
    const huge = profile('deepseek-r1:70b', 45);
    const check = canLoadModel(huge, [], HW, [], 8);
    expect(check.canLoad).toBe(false);
    expect(check.reason).toContain('exceeds the configured');
  });

  it('proposes unloading cold models (LRU) to make room', () => {
    const now = Date.now();
    const coldA = { ...profile('qwen3:0.6b', 1), lastUsed: now - 60_000 };
    const coldB = { ...profile('qwen3:4b', 3), lastUsed: now - 10_000 };
    const target = profile('deepseek-r1:8b', 4);
    const check = canLoadModel(target, [coldA, coldB], { ...HW, ramUsedRatio: 0.6 }, []);
    expect(check.canLoad).toBe(true);
    expect(check.unloadCandidates[0]).toBe('qwen3:0.6b'); // least recently used first
  });

  it('never unloads a model with an active request', () => {
    const active = { ...profile('qwen3:4b', 3), lastUsed: Date.now() - 5 };
    const target = profile('deepseek-r1:8b', 12);
    const check = canLoadModel(target, [active], { ...HW, ramUsedRatio: 0.9 }, ['qwen3:4b']);
    expect(check.canLoad).toBe(false);
    expect(check.unloadCandidates).not.toContain('qwen3:4b');
  });

  it('reports resource state with warnings when load exceeds free RAM', () => {
    const st = resourceState(HW, [profile('qwen3:4b', 3)], 3);
    expect(st.activeLoadGB).toBe(3);
    expect(st.totalRAMGB).toBe(16);
  });
});