import { describe, it, expect } from 'vitest';
import { composeResponse } from '../src/composer';

function attempt(model: string, text: string, confidence: 'HIGH' | 'MEDIUM' | 'LOW' | 'FAILED' = 'MEDIUM') {
  return { model, text, role: 'PRIMARY', timeMs: 10, evaluation: { confidence, kind: 'good' as const, detail: 'ok' } };
}

describe('response composer', () => {
  it('returns the single usable attempt unchanged', () => {
    const out = composeResponse({ requestText: 'q', attempts: [attempt('a', 'answer a')], finalConfidence: 'MEDIUM' });
    expect(out.answer).toBe('answer a');
  });

  it('prefers the highest-confidence usable attempt across models', () => {
    const out = composeResponse({
      requestText: 'q',
      attempts: [attempt('a', 'low confidence answer', 'LOW'), attempt('b', 'high confidence answer', 'HIGH')],
      finalConfidence: 'HIGH',
    });
    expect(out.answer).toBe('high confidence answer');
  });

  it('carries honest uncertainty notes, not fake percentages', () => {
    const out = composeResponse({ requestText: 'q', attempts: [attempt('a', 'partial')], finalConfidence: 'LOW' });
    expect(out.note).toContain('low confidence');
    expect(out.answer).toBe('partial');
  });

  it('never leaks the model-switching trail into the answer', () => {
    const out = composeResponse({
      requestText: 'q',
      attempts: [attempt('ralpha', 'text'), attempt('rbeta', 'better', 'MEDIUM'), attempt('rgamma', 'best', 'HIGH')],
      finalConfidence: 'HIGH',
    });
    expect(out.answer).toBe('best');
    expect(out.answer).not.toContain('gamma');
  });

  it('handles empty attempts gracefully', () => {
    const out = composeResponse({ requestText: 'q', attempts: [], finalConfidence: null });
    expect(out.answer).toBe('');
    expect(out.note).toBeUndefined();
  });
});