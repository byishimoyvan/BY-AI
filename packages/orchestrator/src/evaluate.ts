import type { Evaluation, EvaluationKind, TaskProfile } from './types';

/**
 * The ResultEvaluator decides whether a response is *usable*, never whether it
 * is *true*. It is purely a routing/reliability mechanism: empty, truncated,
 * refused, unsupported, or timeout-detected outputs signal the orchestrator to
 * try the next capable model. It cannot (and must not) judge correctness.
 */
export interface EvaluateOptions {
  expectedOutputLength?: TaskProfile['expectedOutputLength'];
  expectedMinLength?: number;
  timedOut?: boolean;
  cancelled?: boolean;
}

const REFUSAL_RE =
  /\b(i('m|am)? (sorry|cannot|can'?t|unable to)|unable to (answer|process)|can'?t (see|read|process|analyze)|no (vision|image|model) support|cannot (detect|access)|i don'?t have (access|vision|the image)|as an ai|only.*text)/i;
const ERROR_RE = /\b(error|internal failure|serving error|failed to generate|out of context|context overflow)\b/i;

export function evaluateResponse(text: string, options: EvaluateOptions = {}): Evaluation {
  if (options.cancelled) {
    return { confidence: 'FAILED', kind: 'incomplete', detail: 'cancelled by the user before completion' };
  }
  if (options.timedOut) {
    return { confidence: 'FAILED', kind: 'timeout', detail: 'the model did not answer within the deadline' };
  }

  const trimmed = (text ?? '').trim();

  if (trimmed.length === 0) {
    return { confidence: 'FAILED', kind: 'empty', detail: 'the model returned an empty response' };
  }

  if (REFUSAL_RE.test(trimmed)) {
    return { confidence: 'LOW', kind: 'unsupported', detail: 'the model signalled it cannot handle the request' };
  }

  if (ERROR_RE.test(trimmed)) {
    return { confidence: 'FAILED', kind: 'tool-failure', detail: 'the model emitted a generation/server error' };
  }

  const min = options.expectedMinLength ?? minFor(options.expectedOutputLength);
  if (trimmed.length < min) {
    return { confidence: 'LOW', kind: 'too-short', detail: `response is shorter than expected (${trimmed.length} chars < ${min})` };
  }

  if (/hallucinat|made up|not (in|found in) (the )?(file|document|pdf)/i.test(trimmed)) {
    return { confidence: 'LOW', kind: 'hallucinated-file', detail: 'the model itself flagged uncertainty about file content' };
  }

  if (trimmed.length < 8) {
    return { confidence: 'MEDIUM', kind: 'incomplete', detail: 'very short answer; treat as partial' };
  }

  return { confidence: 'MEDIUM', kind: 'good', detail: 'usable response' };
}

function minFor(length: TaskProfile['expectedOutputLength'] | undefined): number {
  switch (length) {
    case 'long':
      return 240;
    case 'medium':
      return 96;
    case 'short':
    default:
      return 24;
  }
}