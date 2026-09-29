/**
 * @by-ai-lab/router - BY AI request routing and the fast local path.
 *
 * The rule this package exists to enforce: never make a simple request pay the
 * cost of the most expensive feature in the application.
 */

// Values (functions and classes).
export {
  readClock,
  readClockOffset,
  readClockInZone,
  systemTimeZone,
  resolveZone,
  formatTime,
  formatDate,
  formatDay,
} from './time-service';

export {
  evaluateExpression,
  tryEvaluate,
  formatNumber,
  normalizeExpression,
  normalizeSpokenMath,
  MathError,
} from './safe-math';

export {
  handleTime,
  handleDate,
  handleDay,
  handleRelativeDate,
  handleTimeInZone,
  handleCalculation,
  tryHandleCalculation,
  tryHandlePercent,
  tryHandleConversion,
  tryHandleDefinition,
  tryHandleGreeting,
  tryHandleFarewell,
} from './local-handlers';

export {
  routeRequest,
  requiresModel,
  requiresPlanner,
  nextRequestId,
  REQUEST_CATEGORIES,
} from './request-router';

export {
  REQUEST_TIMEOUTS,
  SUBSYSTEM_TIMEOUTS,
  TimeoutError,
  CancelledError,
  isTimeout,
  isCancelled,
  RequestController,
  withTimeout,
  deadline,
  timeoutFor,
  PriorityQueue,
  PRIORITY_ORDER,
  priorityRank,
} from './lifecycle';

export { DiagnosticsStore, trackRequest } from './diagnostics';

export { RequestPipeline } from './pipeline';

// Types only (isolatedModules-safe re-exports).
export type { ClockReading, Clock } from './time-service';
export type { MathErrorCode } from './safe-math';
export type { FastResult, LocalOperation } from './local-handlers';
export type {
  RequestCategory,
  RouteDecision,
  RouteRequest,
  FastKind,
  Priority,
} from './request-router';
export type {
  RequestOutcome,
  QueueStats,
  SubsystemName,
} from './lifecycle';
export type {
  RequestDiagnostic,
  RequestTiming,
  TimingProbe,
  TrackedRequest,
} from './diagnostics';
export type {
  PipelineResult,
  PipelineOptions,
  HeavyHandler,
  HeavyResult,
  SubsystemFlags,
  AppCommandHandler,
  AppCommandResult,
} from './pipeline';