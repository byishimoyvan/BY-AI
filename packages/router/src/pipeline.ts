/**
 * RequestPipeline - the single entry point every BY AI surface uses.
 *
 *   USER MESSAGE
 *        |
 *        v
 *   RequestRouter.classify            (pure, microseconds)
 *        |
 *        +---- FAST_LOCAL   -> FastHandler, done. No model, no tools, no queue.
 *        +---- APP_COMMAND  -> command registry
 *        +---- ...other      -> the caller supplies a handler
 *
 * The pipeline guarantees:
 *  - FAST_LOCAL NEVER touches the model, knowledge, security, relay, planner,
 *    memory, device manager or the task queue. That is enforced structurally:
 *    those subsystems are only reachable from the non-local branches.
 *  - Every request ends SUCCESS, ERROR, TIMEOUT or CANCELLED.
 *  - Every request is cancellable through a real AbortSignal.
 *  - Every request is timed and recorded for diagnostics.
 */

import {
  FastResult,
  tryHandleCalculation,
  tryHandleConversion,
  tryHandleDefinition,
  tryHandleFarewell,
  tryHandleGreeting,
  tryHandlePercent,
  handleDay,
  handleDate,
  handleRelativeDate,
  handleTime,
  handleTimeInZone,
} from './local-handlers';
import { RouteDecision, RouteRequest, routeRequest, requiresModel, requiresPlanner } from './request-router';
import { CancelledError, RequestController, RequestOutcome, TimeoutError, timeoutFor, withTimeout } from './lifecycle';
import { DiagnosticsStore, trackRequest } from './diagnostics';
import { tryEvaluate } from './safe-math';
import { readClock } from './time-service';

export { DiagnosticsStore } from './diagnostics';

export interface PipelineResult {
  requestId: string;
  category: RouteDecision['category'];
  priority: RouteDecision['priority'];
  /** User-facing text. For FAST_LOCAL this is the whole answer. */
  text: string;
  outcome: RequestOutcome;
  /** True only when an AI model actually produced (part of) the answer. */
  modelUsed: boolean;
  modelName?: string;
  /** Subsystems that were genuinely invoked. */
  toolsUsed: string[];
  knowledgeUsed: boolean;
  securityUsed: boolean;
  deviceUsed: boolean;
  relayUsed: boolean;
  plannerUsed: boolean;
  latencyMs: number;
  timedOut: boolean;
  cancelled: boolean;
  /** Set for FAST_LOCAL so the caller can render without any extra state. */
  fast?: FastResult;
  error?: string;
  /** Diagnostics-only record. Never rendered in normal chat. */
  diagnostic: ReturnType<typeof trackRequest> extends { finish: (...a: never[]) => infer D } ? D : never;
}

export interface AppCommandResult {
  ok: boolean;
  text: string;
}

/** Handlers for the known in-app commands, so they never need the model. */
export type AppCommandHandler = (command: string) => Promise<AppCommandResult> | AppCommandResult;

/** The heavy path: everything that is not FAST_LOCAL. */
export type HeavyHandler = (
  decision: RouteDecision,
  request: RouteRequest,
  controller: RequestController,
  flags: SubsystemFlags
) => Promise<HeavyResult>;

export interface HeavyResult {
  text: string;
  modelUsed: boolean;
  modelName?: string;
  toolsUsed?: string[];
  knowledgeUsed?: boolean;
  securityUsed?: boolean;
  deviceUsed?: boolean;
  relayUsed?: boolean;
  plannerUsed?: boolean;
}

export interface SubsystemFlags {
  modelUsed: boolean;
  modelName?: string;
  knowledgeUsed: boolean;
  securityUsed: boolean;
  deviceUsed: boolean;
  relayUsed: boolean;
  plannerUsed: boolean;
  memoryUsed: boolean;
}

function emptyFlags(): SubsystemFlags {
  return {
    modelUsed: false,
    knowledgeUsed: false,
    securityUsed: false,
    deviceUsed: false,
    relayUsed: false,
    plannerUsed: false,
    memoryUsed: false,
  };
}

export interface PipelineOptions {
  /** Overrides for testing; production uses the real OS clock. */
  now?: () => number;
  /** Handles known application commands without a model. */
  commands?: AppCommandHandler;
  /** Optional diagnostic sink. */
  diagnostics?: DiagnosticsStore;
  /**
   * Per-category deadline overrides. The model timeout in particular is
   * user-configurable, because a large local model on a slow machine legitimately
   * needs longer than a small one.
   */
  timeouts?: Partial<Record<RouteDecision['category'], number>>;
}

export class RequestPipeline {
  private readonly diagnosticsStore: DiagnosticsStore;

  constructor(private readonly options: PipelineOptions = {}) {
    this.diagnosticsStore = options.diagnostics ?? new DiagnosticsStore();
  }

  get diagnostics(): DiagnosticsStore {
    return this.diagnosticsStore;
  }

  /** Classify without executing. Useful for tests and for previews. */
  classify(request: RouteRequest): RouteDecision {
    return routeRequest(request);
  }

  /**
   * Solves a request entirely locally, or returns null.
   * Exposed so a caller can answer without constructing a heavy handler.
   */
  solveLocal(text: string): FastResult | null {
    const decision = routeRequest({ text });
    if (decision.category !== 'FAST_LOCAL' || !decision.fastKind) return null;
    return this.runFastKind(decision.fastKind, text);
  }

  private runFastKind(kind: NonNullable<RouteDecision['fastKind']>, text: string): FastResult | null {
    switch (kind) {
      case 'TIME':
        return handleTime();
      case 'DATE':
        return handleDate();
      case 'DAY':
        return handleDay();
      case 'RELATIVE_DATE': {
        const m = text.toLowerCase();
        return handleRelativeDate(m.includes('tomorrow') ? 1 : m.includes('yesterday') ? -1 : 0);
      }
      case 'TIME_IN_ZONE': {
        const m = text.match(/(?:in|at)\s+([a-z\s]{2,32}?)\s*\??$/i);
        return handleTimeInZone(m ? m[1] : '');
      }
      case 'CALCULATOR': {
        const stripped = text
          .replace(/^\s*(?:what(?:'s| is)?\s*|calculate\s+|compute\s+|solve\s+|evaluate\s+)/i, '')
          .replace(/[?=]\s*$/, '')
          .trim();
        return (
          tryHandlePercent(stripped) ??
          (tryEvaluate(stripped).ok ? tryHandleCalculation(stripped) : null) ??
          tryHandleConversion(stripped)
        );
      }
      case 'GREETING':
        return tryHandleGreeting(text) ?? handleTime();
      case 'FAREWELL':
        return tryHandleFarewell(text) ?? handleTime();
      case 'CONVERSION':
        return tryHandleConversion(text);
      case 'DEFINITION':
        return tryHandleDefinition(text);
      default:
        return null;
    }
  }

  /**
   * The full pipeline.
   *
   * @param controller Optional external controller so the UI's STOP button can
   *                   abort this request for real.
   */
  async handle(
    request: RouteRequest,
    heavy: HeavyHandler,
    controller?: RequestController
  ): Promise<PipelineResult> {
    const text = (request.text ?? '').trim();
    const decision = routeRequest(request);
    const flags = emptyFlags();
    const tracked = trackRequest(decision, text, this.options.now);
    const active =
      controller ?? new RequestController(decision.requestId, decision.category);
    const startedAt = this.nowMs();
    const timeoutMs = this.options.timeouts?.[decision.category] ?? timeoutFor(decision.category);
    // NOTE: the deadline is owned by withTimeout() below, not by `active`.
    // Arming both would start two timers, and whichever fired first would
    // downgrade a genuine TIMEOUT into a CANCELLED.

    const settle = (
      outcome: RequestOutcome,
      payload: {
        text: string;
        error?: string;
        fast?: FastResult;
        modelUsed?: boolean;
        modelName?: string;
      }
    ): PipelineResult => {
      const latencyMs = Math.max(0, Math.round(this.nowMs() - startedAt));
      // Flags MUST be written before finish() reads them.
      tracked.flags.modelUsed = payload.modelUsed ?? flags.modelUsed;
      if (payload.modelName) tracked.flags.modelName = payload.modelName;
      flags.modelUsed = tracked.flags.modelUsed;
      const diagnostic = tracked.finish(outcome, payload.error, text);
      this.diagnosticsStore.record(diagnostic);
      return {
        requestId: decision.requestId,
        category: decision.category,
        priority: decision.priority,
        text: payload.text,
        outcome,
        modelUsed: flags.modelUsed,
        ...(payload.modelName ? { modelName: payload.modelName } : {}),
        toolsUsed: diagnostic.toolsUsed,
        knowledgeUsed: flags.knowledgeUsed,
        securityUsed: flags.securityUsed,
        deviceUsed: flags.deviceUsed,
        relayUsed: flags.relayUsed,
        plannerUsed: flags.plannerUsed,
        latencyMs,
        timedOut: outcome === 'TIMEOUT',
        cancelled: outcome === 'CANCELLED',
        ...(payload.fast ? { fast: payload.fast } : {}),
        ...(payload.error ? { error: payload.error } : {}),
        diagnostic,
      };
    };

    try {
      // ---------------- FAST LOCAL: the whole point of Phase 72.
      //
      // Nothing below this line is reachable from here. No model, no knowledge,
      // no security, no relay, no device manager, no planner, no memory, no
      // conversation history. It is a pure function call on the OS clock.
      if (decision.category === 'FAST_LOCAL') {
        tracked.probe.mark('handler');
        const result = this.runFastKind(decision.fastKind as NonNullable<RouteDecision['fastKind']>, text);
        if (result) {
          active.complete();
          return settle('SUCCESS', { text: result.answer, fast: result });
        }
        // A classification that produced no answer is a router miss, not a
        // failure: fall through to the heavy path rather than lying.
      }

      // ---------------- Known in-app commands: no model.
      if (decision.category === 'APP_COMMAND' && this.options.commands) {
        tracked.probe.mark('handler');
        const result = await this.options.commands(text);
        active.complete();
        return settle(result.ok ? 'SUCCESS' : 'ERROR', {
          text: result.text,
          ...(result.ok ? {} : { error: result.text }),
        });
      }

      // ---------------- Everything else needs the heavy path.
      tracked.probe.mark('handler');
      if (requiresPlanner(decision.category)) flags.plannerUsed = true;

      const result = await withTimeout(decision.category, timeoutMs, async (ctl) => {
        active.onCancel(() => ctl.cancel());
        return heavy(decision, request, ctl, flags);
      });

      tracked.probe.mark('tool');
      active.complete();
      for (const tool of result.toolsUsed ?? []) tracked.toolsUsed.add(tool);
      tracked.flags.firstTokenMs = (result as { firstTokenMs?: number }).firstTokenMs;
      return settle('SUCCESS', {
        text: result.text,
        modelUsed: result.modelUsed,
        ...(result.modelName ? { modelName: result.modelName } : {}),
      });
    } catch (err) {
      if (err instanceof TimeoutError) {
        return settle('TIMEOUT', {
          text: 'BY AI is taking longer than expected. You can stop it or try again.',
          error: err.message,
        });
      }
      if (err instanceof CancelledError) {
        return settle('CANCELLED', { text: 'Stopped.', error: err.message });
      }
      const message = err instanceof Error ? err.message : String(err);
      return settle('ERROR', {
        text: 'I could not finish that. The technical detail is in Developer Diagnostics.',
        error: message,
      });
    }
  }

  private nowMs(): number {
    return this.options.now ? this.options.now() : Date.now();
  }
}

export { requiresModel, requiresPlanner, readClock };
