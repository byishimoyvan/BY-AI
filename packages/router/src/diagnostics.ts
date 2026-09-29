/**
 * Diagnostics - internal latency instrumentation.
 *
 * Timing data is deliberately NOT rendered in normal chat. It is exposed only
 * through SETTINGS -> ADVANCED -> DIAGNOSTICS, exactly as the spec requires, so
 * a user asking "what time is it" sees a sentence and nothing else.
 */

import { RequestCategory, RouteDecision } from './request-router';
import { RequestOutcome } from './lifecycle';

export interface RequestTiming {
  /** request received -> classification complete */
  routerMs: number;
  /** handler execution only */
  handlerMs: number;
  /** model start -> first token (undefined when no model was used) */
  firstTokenMs?: number;
  /** whole model call */
  modelMs?: number;
  /** total subsystem/tool time */
  toolMs?: number;
  /** request received -> final response */
  totalMs: number;
}

export interface RequestDiagnostic {
  requestId: string;
  /** The user's first 80 characters. Internal only. */
  preview: string;
  category: RequestCategory;
  priority: string;
  fastKind?: string;
  reason: string;
  modelUsed: boolean;
  modelName?: string;
  toolsUsed: string[];
  knowledgeUsed: boolean;
  securityUsed: boolean;
  deviceUsed: boolean;
  relayUsed: boolean;
  plannerUsed: boolean;
  memoryUsed: boolean;
  outcome: RequestOutcome;
  timedOut: boolean;
  cancelled: boolean;
  timing: RequestTiming;
  at: string;
  error?: string;
}

const MAX_RECORDS = 50;

/** Bounded ring of recent request diagnostics, newest last. */
export class DiagnosticsStore {
  private records: RequestDiagnostic[] = [];

  record(entry: RequestDiagnostic): void {
    this.records.push(entry);
    if (this.records.length > MAX_RECORDS) {
      this.records.splice(0, this.records.length - MAX_RECORDS);
    }
  }

  get last(): RequestDiagnostic | null {
    return this.records.length ? this.records[this.records.length - 1] : null;
  }

  recent(limit = 20): RequestDiagnostic[] {
    return this.records.slice(-limit).reverse();
  }

  clear(): void {
    this.records = [];
  }

  /** Simple aggregates, diagnostics page only. */
  summary(): {
    count: number;
    fastLocal: number;
    modelUsed: number;
    timeouts: number;
    cancelled: number;
    avgFastLocalMs: number;
    avgModelFirstTokenMs: number;
    p95TotalMs: number;
  } {
    const count = this.records.length;
    if (!count) {
      return {
        count: 0,
        fastLocal: 0,
        modelUsed: 0,
        timeouts: 0,
        cancelled: 0,
        avgFastLocalMs: 0,
        avgModelFirstTokenMs: 0,
        p95TotalMs: 0,
      };
    }
    const fast = this.records.filter((r) => r.category === 'FAST_LOCAL');
    const modelRuns = this.records.filter((r) => r.modelUsed && r.timing.firstTokenMs !== undefined);
    const totals = this.records.map((r) => r.timing.totalMs).sort((a, b) => a - b);
    const p95Index = Math.min(totals.length - 1, Math.floor(totals.length * 0.95));
    return {
      count,
      fastLocal: fast.length,
      modelUsed: this.records.filter((r) => r.modelUsed).length,
      timeouts: this.records.filter((r) => r.timedOut).length,
      cancelled: this.records.filter((r) => r.cancelled).length,
      avgFastLocalMs: fast.length ? Math.round(fast.reduce((a, r) => a + r.timing.totalMs, 0) / fast.length) : 0,
      avgModelFirstTokenMs: modelRuns.length
        ? Math.round(modelRuns.reduce((a, r) => a + (r.timing.firstTokenMs ?? 0), 0) / modelRuns.length)
        : 0,
      p95TotalMs: totals[p95Index] ?? 0,
    };
  }
}

/** Increments phase marks for one in-flight request. */
export class TimingProbe {
  private marks = new Map<string, number>();

  constructor(private readonly now: () => number = () => performance.now()) {}

  mark(name: string): void {
    this.marks.set(name, this.now());
  }

  since(name: string): number {
    const start = this.marks.get(name);
    if (start === undefined) return 0;
    return Math.max(0, Math.round(this.now() - start));
  }
}

export interface TrackedRequest {
  requestId: string;
  decision: RouteDecision;
  probe: TimingProbe;
  startedAt: number;
  toolsUsed: Set<string>;
  flags: {
    modelUsed: boolean;
    modelName?: string;
    knowledgeUsed: boolean;
    securityUsed: boolean;
    deviceUsed: boolean;
    relayUsed: boolean;
    plannerUsed: boolean;
    memoryUsed: boolean;
    firstTokenMs?: number;
    modelMs?: number;
  };
  finish(outcome: RequestOutcome, error?: string, preview?: string): RequestDiagnostic;
}

/** Creates a tracked request so every path records the same fields. */
export function trackRequest(
  decision: RouteDecision,
  preview: string,
  now: () => number = () => performance.now()
): TrackedRequest {
  const probe = new TimingProbe(now);
  const startedAt = now();
  probe.mark('router');

  return {
    requestId: decision.requestId,
    decision,
    probe,
    startedAt,
    toolsUsed: new Set<string>(),
    flags: {
      modelUsed: false,
      knowledgeUsed: false,
      securityUsed: false,
      deviceUsed: false,
      relayUsed: false,
      plannerUsed: false,
      memoryUsed: false,
    },
    finish(outcome, error, previewOverride) {
      const total = Math.max(0, Math.round(now() - startedAt));
      return {
        requestId: decision.requestId,
        preview: (previewOverride ?? preview).slice(0, 80),
        category: decision.category,
        priority: decision.priority,
        ...(decision.fastKind ? { fastKind: decision.fastKind } : {}),
        reason: decision.reason,
        modelUsed: this.flags.modelUsed,
        ...(this.flags.modelName ? { modelName: this.flags.modelName } : {}),
        toolsUsed: Array.from(this.toolsUsed),
        knowledgeUsed: this.flags.knowledgeUsed,
        securityUsed: this.flags.securityUsed,
        deviceUsed: this.flags.deviceUsed,
        relayUsed: this.flags.relayUsed,
        plannerUsed: this.flags.plannerUsed,
        memoryUsed: this.flags.memoryUsed,
        outcome,
        timedOut: outcome === 'TIMEOUT',
        cancelled: outcome === 'CANCELLED',
        timing: {
          routerMs: probe.since('router'),
          handlerMs: probe.since('handler'),
          ...(this.flags.firstTokenMs !== undefined ? { firstTokenMs: this.flags.firstTokenMs } : {}),
          ...(this.flags.modelMs !== undefined ? { modelMs: this.flags.modelMs } : {}),
          toolMs: probe.since('tool'),
          totalMs: total,
        },
        at: new Date().toISOString(),
        ...(error ? { error } : {}),
      };
    },
  };
}
