import { describe, it, expect } from 'vitest';
import { ModelHealthService } from '../src/health';

describe('model health service', () => {
  it('records successes and failures with counts and cache timestamps', () => {
    const h = new ModelHealthService(() => 1234);
    h.seed([{ model: 'a', reachable: true, responding: true, failed: false, successCount: 0, failureCount: 0, averageLatencyMs: null, loaded: false }]);
    h.recordResult('a', true, 40);
    h.recordResult('a', false, undefined, 'boom');
    const r = h.get('a')!;
    expect(r.successCount).toBe(1);
    expect(r.failureCount).toBe(1);
    expect(r.lastChecked).toBe(1234);
    expect(r.lastFailure).toBe(1234);
  });

  it('keeps an exponential-ish average latency', () => {
    const h = new ModelHealthService();
    h.seed([{ model: 'a', reachable: true, responding: true, failed: false, successCount: 0, failureCount: 0, averageLatencyMs: null, loaded: false }]);
    h.recordResult('a', true, 100);
    h.recordResult('a', true, 100);
    expect(h.get('a')?.averageLatencyMs).toBe(100);
  });

  it('picks the lowest-latency healthy candidate', async () => {
    const h = new ModelHealthService();
    h.seed([
      { model: 'slow', reachable: true, responding: true, failed: false, successCount: 1, failureCount: 0, averageLatencyMs: 500, loaded: true },
      { model: 'fast', reachable: true, responding: true, failed: false, successCount: 1, failureCount: 0, averageLatencyMs: 12, loaded: true },
    ]);
    expect(h.bestByLatency(['slow', 'fast'])).toBe('fast');
  });

  it('cached checks update reachability without pinging', () => {
    const h = new ModelHealthService(() => 99);
    h.seed([{ model: 'x', reachable: true, responding: true, failed: false, successCount: 0, failureCount: 0, averageLatencyMs: null, loaded: false }]);
    h.markChecked('x', false, false);
    const r = h.get('x')!;
    expect(r.reachable).toBe(false);
    expect(r.lastChecked).toBe(99);
  });
});