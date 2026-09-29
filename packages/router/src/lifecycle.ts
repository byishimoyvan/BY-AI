/**
 * Timeouts, cancellation and priorities.
 *
 * THE RULE: no user-visible operation may wait forever. Every external promise
 * BY AI awaits must have a deadline and must be able to observe cancellation.
 * There is no fifth state - a request always ends SUCCESS, ERROR, TIMEOUT or
 * CANCELLED.
 */

import { Priority, RequestCategory } from './request-router';

// ------------------------------------------------------------------ timeouts

/**
 * Explicit, per-category deadlines. FAST_LOCAL is deliberately tiny: it never
 * touches anything external, so if it takes longer than this something is
 * genuinely wrong and should surface as a timeout rather than a hang.
 */
export const REQUEST_TIMEOUTS: Record<RequestCategory, number> = {
  FAST_LOCAL: 1_000,
  APP_COMMAND: 5_000,
  NORMAL_AI: 120_000,
  VOICE: 90_000,
  CODE: 180_000,
  KNOWLEDGE: 60_000,
  WEB_RESEARCH: 90_000,
  SECURITY: 300_000,
  DEVICE: 45_000,
  REMOTE_ACTION: 60_000,
  FILE_OPERATION: 60_000,
  PROJECT: 600_000,
  COMPLEX_AGENT: 600_000,
};

/** Deadlines for the other subsystems, keyed by what is being waited on. */
export const SUBSYSTEM_TIMEOUTS = {
  /** A plain invoke() over the preload bridge. */
  ipcInvoke: 15_000,
  /** Reaching the local model server at all. */
  modelConnect: 5_000,
  /** One non-streaming generation. */
  modelGenerate: 120_000,
  /** Time to first streamed token. */
  modelFirstToken: 30_000,
  /** A model health probe. */
  modelHealth: 3_000,
  /** An Ollama /api/tags discovery call. */
  modelDiscovery: 5_000,
  /** A relay round trip. */
  relayRequest: 15_000,
  /** Waiting for a phone to confirm a pairing request. */
  pairingPoll: 120_000,
  /** A device status refresh. */
  deviceStatus: 10_000,
  /** A security scan. */
  securityScan: 120_000,
  /** One interactive approval prompt. */
  approval: 300_000,
  /** A TTS utterance. */
  tts: 30_000,
  /** A speech-to-text capture window. */
  stt: 15_000,
  /** Reading a small text file. */
  fileRead: 10_000,
  /** Extracting text from a PDF. */
  filePdf: 120_000,
  /** Converting a spreadsheet or office document. */
  fileOffice: 60_000,
  /** Writing a derived artefact. */
  fileWrite: 30_000,
  /** One knowledge query. */
  knowledgeQuery: 20_000,
  /** Background maintenance. */
  background: 60_000,
} as const;

export type SubsystemName = keyof typeof SUBSYSTEM_TIMEOUTS;

export function timeoutFor(category: RequestCategory): number {
  return REQUEST_TIMEOUTS[category] ?? SUBSYSTEM_TIMEOUTS.background;
}

// ------------------------------------------------------------------- errors

export type RequestOutcome = 'SUCCESS' | 'ERROR' | 'TIMEOUT' | 'CANCELLED';

export class TimeoutError extends Error {
  readonly outcome: RequestOutcome = 'TIMEOUT';
  constructor(readonly label: string, readonly timeoutMs: number) {
    super(`${label} timed out after ${timeoutMs}ms`);
    this.name = 'TimeoutError';
  }
}

export class CancelledError extends Error {
  readonly outcome: RequestOutcome = 'CANCELLED';
  constructor(readonly label: string) {
    super(`${label} was cancelled`);
    this.name = 'CancelledError';
  }
}

export function isTimeout(err: unknown): err is TimeoutError {
  return err instanceof TimeoutError || (err instanceof Error && err.name === 'TimeoutError');
}

export function isCancelled(err: unknown): err is CancelledError {
  return (
    err instanceof CancelledError ||
    (err instanceof Error && (err.name === 'AbortError' || err.name === 'CancelledError'))
  );
}

// -------------------------------------------------------------- cancellation

/**
 * RequestController - the real cancellation primitive.
 *
 * Unlike the previous behaviour, where "stop" only hid the spinner while the
 * backend kept working, this actually aborts the underlying operation: the
 * model request, the HTTP fetch, the file read, the stream.
 */
export class RequestController {
  private readonly abort = new AbortController();
  private readonly cleanups = new Set<() => void>();
  private settled: RequestOutcome | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(readonly requestId: string = `ctl_${Date.now().toString(36)}`, private readonly label = 'request') {}

  /** The signal to hand to fetch, streams, child processes, etc. */
  get signal(): AbortSignal {
    return this.abort.signal;
  }

  get done(): boolean {
    return this.abort.signal.aborted;
  }

  get outcome(): RequestOutcome | null {
    return this.settled;
  }

  /** Throws CancelledError if the operation has already been stopped. */
  throwIfCancelled(): void {
    if (this.abort.signal.aborted) throw new CancelledError(this.label);
  }

  /** Registers a resource to release when this request stops. */
  onCancel(fn: () => void): () => void {
    if (this.abort.signal.aborted) {
      fn();
      return () => undefined;
    }
    this.cleanups.add(fn);
    return () => this.cleanups.delete(fn);
  }

  /** Rejects with a TimeoutError if the deadline passes. */
  armTimeout(timeoutMs: number): void {
    if (timeoutMs <= 0) return;
    this.disarmTimeout();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.cancel('timeout');
    }, timeoutMs);
    // A pending timer must never hold the process open.
    if (typeof this.timer === 'object' && this.timer && 'unref' in this.timer) {
      (this.timer as unknown as { unref: () => void }).unref();
    }
  }

  disarmTimeout(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** Stops the work. Safe to call repeatedly. */
  cancel(reason: 'user' | 'timeout' = 'user'): RequestOutcome {
    if (this.settled) return this.settled;
    this.settled = reason === 'timeout' ? 'TIMEOUT' : 'CANCELLED';
    this.disarmTimeout();
    for (const fn of this.cleanups) {
      try {
        fn();
      } catch {
        /* a failing cleanup must not block the rest */
      }
    }
    this.cleanups.clear();
    if (!this.abort.signal.aborted) this.abort.abort();
    return this.settled;
  }

  /** Records a successful completion and releases resources. */
  complete(): void {
    this.disarmTimeout();
    this.settled = this.settled ?? 'SUCCESS';
    this.cleanups.clear();
  }

  /** Records a failure and releases resources. */
  fail(): void {
    this.disarmTimeout();
    this.settled = this.settled ?? 'ERROR';
    this.cleanups.clear();
  }
}

// ---------------------------------------------------------------- withTimeout

/**
 * Runs `work` with a hard deadline and real cancellation.
 *
 * The work function receives the controller so it can pass the signal down to
 * fetch/child processes. Whatever happens, this promise settles exactly once
 * with SUCCESS, an error, a TimeoutError or a CancelledError - never "pending".
 */
export async function withTimeout<T>(
  label: string,
  timeoutMs: number,
  work: (controller: RequestController) => Promise<T>
): Promise<T> {
  const controller = new RequestController(`t_${Date.now().toString(36)}`, label);
  controller.armTimeout(timeoutMs);

  let workPromise: Promise<T>;
  try {
    workPromise = work(controller);
  } catch (err) {
    controller.fail();
    throw err;
  }

  // The work function registers its own cancel handler when it starts, which is
  // BEFORE this race handler. Without the wrapper below, a work function that
  // rejects on cancellation would win the race and mask the real reason: we must
  // report TIMEOUT or CANCELLED, never a bare "aborted" from the inner work.
  const guarded = workPromise.catch((err) => {
    if (controller.outcome === 'TIMEOUT') throw new TimeoutError(label, timeoutMs);
    if (controller.outcome === 'CANCELLED') throw new CancelledError(label);
    throw err;
  });

  try {
    const result = await Promise.race([
      guarded,
      new Promise<never>((_resolve, reject) => {
        controller.onCancel(() =>
          reject(controller.outcome === 'TIMEOUT' ? new TimeoutError(label, timeoutMs) : new CancelledError(label))
        );
      }),
    ]);
    controller.complete();
    return result;
  } catch (err) {
    if (isTimeout(err) || isCancelled(err)) {
      controller.cancel(controller.outcome === 'TIMEOUT' ? 'timeout' : 'user');
    } else {
      controller.fail();
    }
    throw err;
  }
}

/** A promise that rejects with TimeoutError, without wrapping any work. */
export function deadline<T>(promise: Promise<T>, label: string, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new TimeoutError(label, timeoutMs)), timeoutMs);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// ------------------------------------------------------------------ priority

export const PRIORITY_ORDER: readonly Priority[] = ['P0', 'P1', 'P2', 'P3', 'P4', 'P5'] as const;

/** Lower number = more important. Background work must never starve the user. */
export function priorityRank(p: Priority): number {
  return PRIORITY_ORDER.indexOf(p);
}

export interface QueueStats {
  pending: number;
  running: number;
  byPriority: Record<Priority, number>;
}

interface QueueEntry {
  priority: Priority;
  seq: number;
  run: () => Promise<unknown>;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
}

/**
 * PriorityQueue - a strict-priority scheduler with FIFO inside each priority.
 *
 * The key property: a P5 background task can never start while a P0 user request
 * is waiting. When higher-priority work arrives while something is running, the
 * running item is allowed to finish (we never kill real work mid-flight) but the
 * next slot always goes to the most important waiting item.
 */
export class PriorityQueue {
  private readonly entries: QueueEntry[] = [];
  /** Number of slots in use. Counted, not tracked by id, so a task that throws
   * synchronously can never leak a slot and deadlock the queue forever. */
  private running = 0;
  private seq = 0;

  constructor(private readonly concurrency = 1) {}

  get stats(): QueueStats {
    const byPriority: Record<Priority, number> = { P0: 0, P1: 0, P2: 0, P3: 0, P4: 0, P5: 0 };
    for (const e of this.entries) byPriority[e.priority] += 1;
    return { pending: this.entries.length, running: this.running, byPriority };
  }

  submit<T>(priority: Priority, run: () => Promise<T>, _id?: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.entries.push({
        priority,
        seq: this.seq++,
        run: run as () => Promise<unknown>,
        // The erasure is safe and local: this closure is only ever invoked with
        // the T that `run` produced.
        resolve: (v) => resolve(v as T),
        reject,
      });
      queueMicrotask(() => this.drain());
    });
  }

  private drain(): void {
    while (this.running < this.concurrency && this.entries.length > 0) {
      // Pick the most important entry; FIFO within a priority band.
      let bestIndex = 0;
      for (let i = 1; i < this.entries.length; i += 1) {
        if (priorityRank(this.entries[i].priority) < priorityRank(this.entries[bestIndex].priority)) {
          bestIndex = i;
        }
      }
      const [entry] = this.entries.splice(bestIndex, 1);
      this.running += 1;
      // The slot is released in a finally, so a rejected or throwing task still
      // frees it and the next waiting item starts.
      void (async () => {
        try {
          entry.resolve(await entry.run());
        } catch (err) {
          entry.reject(err);
        } finally {
          this.running -= 1;
          this.drain();
        }
      })();
    }
  }
}
