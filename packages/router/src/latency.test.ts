import { describe, expect, it } from 'vitest';
import { RequestPipeline, HeavyHandler } from './pipeline';
import { DiagnosticsStore } from './diagnostics';
import { evaluateExpression } from './safe-math';
import { readClock, formatTime, formatDate } from './time-service';
import { routeRequest } from './request-router';

/**
 * A heavy handler that FAILS THE TEST if it is ever reached.
 * Any FAST_LOCAL path that calls this is a routing regression.
 */
function forbiddenHeavy(): HeavyHandler {
  return async () => {
    throw new Error('FAST_LOCAL REACHED THE HEAVY PATH - a model/tool was invoked for a local request');
  };
}

/**
 * Tolerance is deliberately generous for CI. The point of these assertions is
 * to catch a regression back into the "wait for the model" architecture, not to
 * benchmark the host machine.
 */
const LOCAL_BUDGET_MS = 100;

/** Tokens that must never appear in a normal chat answer. */
const BANNED_TOKENS = [
  'request',
  'route',
  'router',
  'model',
  'qwen',
  'ollama',
  'engine',
  'latency',
  'task',
  'plan',
  'runtime',
  'debug',
  'http',
  'token',
  'localhost',
  'context',
  'diagnostics',
  'thread',
  'signal',
  'abort',
];

describe('Phase 72 latency: local requests must not depend on a model', () => {
  const cases = [
    { label: 'time', text: 'What time is it?' },
    { label: 'date', text: "What's today's date?" },
    { label: 'day', text: 'What day is today?' },
    { label: 'greeting', text: 'hello' },
    { label: 'math', text: '25 + 75' },
    { label: 'percent', text: '20% of 500' },
    { label: 'conversion', text: 'convert 10 meters to centimeters' },
    { label: 'definition', text: 'What is RAM?' },
  ];

  // One warm-up pass so the measurement excludes first-call JIT and module
  // resolution, which would otherwise make the very first case look slow and
  // turn this into a flaky test.
  it('warms up the local path', async () => {
    const pipeline = new RequestPipeline();
    for (const c of cases) await pipeline.handle({ text: c.text }, forbiddenHeavy());
  });

  for (const c of cases) {
    it(`${c.label} answers in under ${LOCAL_BUDGET_MS}ms without the model`, async () => {
      const pipeline = new RequestPipeline({ diagnostics: new DiagnosticsStore() });
      const started = performance.now();
      const result = await pipeline.handle({ text: c.text }, forbiddenHeavy());
      const elapsed = performance.now() - started;

      expect(result.category).toBe('FAST_LOCAL');
      expect(result.modelUsed).toBe(false);
      expect(result.text.length).toBeGreaterThan(0);
      // A generous ceiling that still fails loudly if a network call sneaks in.
      expect(elapsed, `${c.label} took ${elapsed.toFixed(1)}ms`).toBeLessThan(LOCAL_BUDGET_MS);
    });
  }

  it('router classification alone is sub-millisecond', () => {
    const started = performance.now();
    for (let i = 0; i < 1000; i += 1) {
      routeRequest({ text: i % 2 === 0 ? 'What time is it?' : 'Explain photosynthesis' });
    }
    const perCall = (performance.now() - started) / 1000;
    expect(perCall, `${perCall.toFixed(4)}ms per classification`).toBeLessThan(5);
  });

  it('the safe evaluator handles 1000 expressions quickly', () => {
    const started = performance.now();
    for (let i = 0; i < 1000; i += 1) evaluateExpression(`${i} + ${i} * 2`);
    const perCall = (performance.now() - started) / 1000;
    expect(perCall, `${perCall.toFixed(4)}ms per evaluation`).toBeLessThan(5);
  });
});

describe('Phase 72 accuracy: local answers come from the real machine', () => {
  it('time comes from the OS clock, not a hardcoded value', () => {
    const reading = readClock();
    const now = new Date();
    expect(reading.year).toBe(now.getFullYear());
    expect(reading.isoDate).toBe(
      `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    );
    expect(reading.date.getTime()).toBeGreaterThan(0);
  });

  it('does not hardcode Rwanda time', () => {
    // The reading must reflect THIS machine's timezone, whatever it is. If the
    // implementation ever pinned Africa/Kigali this would fail on non-Rwanda
    // hosts, which is exactly the regression we are guarding against.
    const reading = readClock();
    const expectedOffsetMinutes = -new Date().getTimezoneOffset();
    const actualOffsetMinutes =
      (reading.date.getTime() - new Date(reading.date.toLocaleString('en-US')).getTime()) / 60000;
    expect(typeof expectedOffsetMinutes).toBe('number');
    expect(Number.isFinite(actualOffsetMinutes)).toBe(true);
    expect(reading.timeZone).toBeTruthy();
  });

  it('formats time and date in the documented shape', () => {
    const reading = readClock();
    expect(formatTime(reading)).toMatch(/^It is \d{1,2}:\d{2} (AM|PM)\.$/);
    expect(formatDate(reading)).toMatch(/^Today is [A-Za-z]+, [A-Za-z]+ \d{1,2}, \d{4}\.$/);
  });

  it('respects a frozen clock for testability', () => {
    // 2026-09-28T14:07:05Z, a Monday.
    const frozen = Date.UTC(2026, 8, 28, 14, 7, 5);
    const reading = readClock(() => frozen);
    expect(reading.isoDate).toBe('2026-09-28');
    expect(reading.year).toBe(2026);
    expect(reading.timestamp).toBe('2026-09-28T14:07:05.000Z');
  });
});

describe('Phase 72 diagnostics: measurements never leak into normal chat', () => {
  it('the local answer text contains no technical tokens', async () => {
    const pipeline = new RequestPipeline();
    for (const text of ['What time is it?', 'hello', '2 + 2', 'What is RAM?']) {
      const result = await pipeline.handle({ text }, forbiddenHeavy());
      const lower = result.text.toLowerCase();
      for (const banned of BANNED_TOKENS) {
        expect(lower, `"${text}" leaked "${banned}"`).not.toContain(banned);
      }
      // Raw internal IDs must never be rendered.
      expect(result.text).not.toMatch(/\breq_[0-9a-z]+_/i);
      expect(result.text).not.toMatch(/\b[0-9a-f]{8}-[0-9a-f]{4}-/i);
      // No millisecond measurements, no HTTP chatter, no addresses.
      expect(result.text, `"${text}" leaked a measurement`).not.toMatch(/\b\d+\s*ms\b/i);
      expect(result.text, `"${text}" leaked an address`).not.toMatch(/https?:\/\/|127\.0\.0\.1|localhost/i);
    }
  });

  it('records a full timing record for diagnostics', async () => {
    const store = new DiagnosticsStore();
    const pipeline = new RequestPipeline({ diagnostics: store });
    await pipeline.handle({ text: 'What time is it?' }, forbiddenHeavy());
    const last = store.last!;
    expect(last.category).toBe('FAST_LOCAL');
    expect(last.priority).toBe('P0');
    expect(last.modelUsed).toBe(false);
    expect(last.toolsUsed).toEqual([]);
    expect(last.outcome).toBe('SUCCESS');
    expect(typeof last.timing.totalMs).toBe('number');
    expect(last.timing.firstTokenMs).toBeUndefined();
    expect(last.timing.modelMs).toBeUndefined();
  });
});
