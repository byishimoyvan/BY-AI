import { describe, it, expect } from 'vitest';
import { budgetContext, estimateTokens, buildPrompt } from '../src/context';

describe('context manager', () => {
  it('estimates tokens as chars/4 (coarse, honest)', () => {
    expect(estimateTokens('hello world')).toBe(3);
    expect(estimateTokens('')).toBe(0);
  });

  it('keeps system + the latest message, drops oldest when over budget', () => {
    const many = [
      { role: 'system', content: 'you are BY AI' },
      ...Array.from({ length: 50 }, (_, i) => ({ role: 'user' as const, content: `message ${i} ${'x'.repeat(100)}` })),
    ];
    const budget = budgetContext(many, 800);
    expect(budget.droppedCount).toBeGreaterThan(0);
    expect(budget.truncated).toBe(true);
    expect(budget.messages.some((m) => m.content.startsWith('message 49'))).toBe(true);
  });

  it('never drops the final live request', () => {
    const msgs = Array.from({ length: 20 }, (_, i) => ({ role: 'user' as const, content: `m${i} ` + 'z'.repeat(200) }));
    const budget = budgetContext(msgs, 500);
    expect(budget.messages.some((m) => m.content.startsWith('m19'))).toBe(true);
  });

  it('annotates the truncation honestly in the prompt', () => {
    const msgs = Array.from({ length: 30 }, (_, i) => ({ role: 'user' as const, content: `m${i} ` + 'q'.repeat(120) }));
    const budget = budgetContext(msgs, 500);
    expect(budget.messages.some((m) => m.content.includes('omitted to fit'))).toBe(true);
  });

  it('builds a plain prompt without exposing internal flows', () => {
    const out = buildPrompt('system', [{ role: 'user', content: 'hi' }, { role: 'user', content: 'bye' }]);
    expect(out).toEqual(['system', 'User: hi', 'User: bye']);
  });
});