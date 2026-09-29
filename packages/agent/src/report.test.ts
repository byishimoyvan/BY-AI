import { describe, it, expect } from 'vitest';
import { describeRunFailure } from './report';

describe('describeRunFailure', () => {
  it('surfaces the real provider error with a mapped reason', () => {
    const out = describeRunFailure({
      status: 'FAILED',
      error: 'AI Error: {"error":{"message":"You have no credits remaining."}}',
    });
    expect(out).toContain('Error:');
    expect(out).toContain('no credits');
    expect(out).toContain('Reason:');
    expect(out).toContain('credits');
  });

  it('reports failed tool calls in Tool:/Error:/Reason: blocks', () => {
    const out = describeRunFailure({
      status: 'FAILED',
      toolCalls: [
        { tool: 'filesystem.write', error: 'EACCES: permission denied' },
        { tool: 'git.commit', approved: true },
      ],
    });
    expect(out).toContain('Tool: filesystem.write');
    expect(out).toContain('Error: EACCES');
    expect(out).toContain('Reason:');
  });

  it('falls back to a clear message when no detail is recorded', () => {
    const out = describeRunFailure({ status: 'FAILED' });
    expect(out).toContain('No detailed failure information');
  });
});