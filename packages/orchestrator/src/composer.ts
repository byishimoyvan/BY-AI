import type { ExecutionAttempt, Evaluation } from './types';

/**
 * The ResponseComposer turns possibly-multiple model outputs into ONE answer.
 * It NEVER reveals internal chain-of-thought or intermediate reasoning flows —
 * it returns a single clear response, carries the highest-confidence usable
 * attempt forward, and appends honest uncertainty notes.
 */
export interface ComposeInput {
  requestText: string;
  attempts: ExecutionAttempt[];
  finalConfidence: Evaluation['confidence'] | null;
  filesReferenced?: string[];
}

export interface ComposedResponse {
  answer: string;
  note?: string;
}

export function composeResponse(input: ComposeInput): ComposedResponse {
  if (input.attempts.length === 0) {
    return { answer: '', note: undefined };
  }

  const used = input.attempts.filter((a) => a.evaluation.kind !== 'timeout' && a.evaluation.kind !== 'empty' && a.text.trim().length > 0);

  if (used.length === 0) {
    const last = input.attempts[input.attempts.length - 1];
    return {
      answer: '',
      note: `The local AI could not produce a usable answer after ${input.attempts.length} attempt(s).`,
    };
  }

  // Prefer the highest-confidence usable output.
  const rank: Record<string, number> = { HIGH: 3, MEDIUM: 2, LOW: 1, FAILED: 0 };
  const best = [...used].sort((a, b) => rank[b.evaluation.confidence] - rank[a.evaluation.confidence] || a.timeMs - b.timeMs)[0];

  const noteParts: string[] = [];
  if (input.finalConfidence === 'LOW') noteParts.push('Answered with low confidence — a higher-capability check may help.');
  if (used.length > 1) noteParts.push(`Reviewed/adjusted across ${used.length} model attempt(s).`);
  if (input.filesReferenced?.length) {
    if (noteParts.length > 0) noteParts.push(`Referenced files: ${input.filesReferenced.slice(0, 3).join(', ')}.`);
  }

  return {
    answer: best.text.trim(),
    note: noteParts.length ? noteParts.join(' ') : undefined,
  };
}