import type { HealthRecord } from './types';

/**
 * Cached model health. Health checks are never loops against every model on
 * every request: recording is O(1) and callers read the cached snapshot. A
 * background tick may call `markChecked` once per model per interval.
 */
export class ModelHealthService {
  private records = new Map<string, HealthRecord>();

  constructor(private now: () => number = Date.now) {}

  seed(records: Iterable<HealthRecord>): void {
    for (const r of records) this.records.set(r.model.toLowerCase(), { ...r });
  }

  get(name: string): HealthRecord | undefined {
    return this.records.get(name.toLowerCase());
  }

  list(): HealthRecord[] {
    return [...this.records.values()];
  }

  recordResult(name: string, ok: boolean, latencyMs?: number, error?: string): void {
    const key = name.toLowerCase();
    const rec = this.records.get(key) ?? {
      model: name,
      reachable: true,
      responding: true,
      failed: false,
      failureCount: 0,
      successCount: 0,
      averageLatencyMs: null,
      loaded: true,
    };
    rec.loaded = true;
    if (ok) {
      rec.successCount += 1;
      rec.failed = false;
      rec.responding = true;
      rec.lastSuccess = this.now();
    } else {
      rec.failureCount += 1;
      rec.failed = true;
      rec.lastFailure = this.now();
      rec.responding = false;
    }
    if (latencyMs !== undefined && Number.isFinite(latencyMs)) {
      const prev = rec.averageLatencyMs;
      rec.averageLatencyMs = prev === null ? latencyMs : prev * 0.7 + latencyMs * 0.3;
    }
    rec.lastChecked = this.now();
    if (error) rec.model = rec.model; // keep identity; errors surface via failed flag
    this.records.set(key, rec);
  }

  markChecked(name: string, reachable: boolean, responding: boolean): void {
    const key = name.toLowerCase();
    const rec = this.records.get(key);
    if (rec) {
      rec.reachable = reachable;
      rec.responding = responding;
      rec.lastChecked = this.now();
    }
  }

  bestByLatency(candidates: string[]): string | undefined {
    let best: string | undefined;
    let bestMs = Infinity;
    for (const name of candidates) {
      const rec = this.records.get(name.toLowerCase());
      const ms = rec?.averageLatencyMs ?? Infinity;
      if (ms < bestMs && rec && rec.responding && rec.reachable) {
        bestMs = ms;
        best = rec.model;
      }
    }
    return best;
  }
}