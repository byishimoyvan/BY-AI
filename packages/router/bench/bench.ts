/**
 * Phase 72 benchmark - real numbers for PHASE-72-PERFORMANCE-REPORT.md.
 *
 *   npx tsx packages/router/bench/bench.ts
 *
 * Warm-up + N iterations of the whole RequestPipeline fast path, so the report
 * captures steady-state per-request latency on THIS machine, not cold start.
 */
import { RequestPipeline, DiagnosticsStore } from '../src/index';
import { routeRequest } from '../src/request-router';
import { evaluateExpression } from '../src/safe-math';
import { readClock } from '../src/time-service';

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function percentile(values: number[], p: number): number {
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1);
  return s[idx];
}

function stats(label: string, ms: number[]): void {
  console.log(
    `${label.padEnd(34)} n=${String(ms.length).padStart(5)}  p50=${median(ms).toFixed(2).padStart(7)}ms  ` +
      `p95=${percentile(ms, 95).toFixed(2).padStart(7)}ms  p99=${percentile(ms, 99).toFixed(2).padStart(7)}ms  ` +
      `p100=${Math.max(...ms).toFixed(2).padStart(7)}ms`
  );
}

const texts = [
  'What time is it?',
  'What is the time in London?',
  "What's today's date?",
  'What day is today?',
  'hello',
  'good morning',
  '2 + 2',
  '15% of 250',
  'convert 10 meters to centimeters',
  'What is RAM?',
  'What time is it in New York?',
  '25 * 4 - 3',
];

async function main(): Promise<void> {
  console.log(`BY AI Phase 72 benchmark — ${process.platform} / ${process.arch}`);
  console.log(`Node ${process.version} — ${new Date().toISOString()}`);
  console.log('');

  // Deterministic local clock for the benchmark (real clock is used in prod).
  const now = () => Date.UTC(2026, 8, 28, 14, 7, 5);
  const pipeline = new RequestPipeline({ diagnostics: new DiagnosticsStore(), now });

  // Cold start.
  await pipeline.handle({ text: 'What time is it?' }, async () => ({ text: 'never', modelUsed: true }) as never);

  // 1) Route classification alone (pure function).
  for (let i = 0; i < 2000; i += 1) routeRequest({ text: texts[i % texts.length] });
  const classify: number[] = [];
  for (let i = 0; i < 20_000; i += 1) {
    const t = performance.now();
    routeRequest({ text: texts[i % texts.length] });
    classify.push(performance.now() - t);
  }
  stats('routeRequest (classification)', classify);

  // 2) Safe math evaluator.
  for (let i = 0; i < 1000; i += 1) evaluateExpression('250 * 4 - 37 + sqrt(81)');
  const math: number[] = [];
  for (let i = 0; i < 10_000; i += 1) {
    const t = performance.now();
    evaluateExpression('250 * 4 - 37 + sqrt(81)');
    math.push(performance.now() - t);
  }
  stats('evaluateExpression', math);

  // 3) Full pipeline (classification + handler + diagnostics record) per message.
  for (let i = 0; i < 100; i += 1) {
    await pipeline.handle({ text: texts[i % texts.length] }, async () => ({ text: 'never', modelUsed: true }) as never);
  }
  const routes: Record<string, number[]> = {};
  for (const t of texts) routes[t] = [];
  for (let i = 0; i < 50; i += 1) {
    for (const t of texts) {
      const started = performance.now();
      await pipeline.handle({ text: t }, async () => ({ text: 'never', modelUsed: true }) as never);
      routes[t].push(performance.now() - started);
    }
  }
  const all: number[] = [];
  for (const t of texts) {
    stats(`pipeline "${t}"`, routes[t]);
    all.push(...routes[t]);
  }
  stats('pipeline all local messages', all);

  // 4) OS clock read accuracy (must follow the real clock).
  const clock = readClock();
  const sys = new Date();
  console.log('');
  console.log(`Clock reading : ${clock.longDate} ${clock.time12} ${clock.meridiem} (${clock.timeZone ?? 'no zone'})`);
  console.log(`System clock  : ${sys.toString()}`);
  console.log(`Clock year    : ${clock.year} === ${sys.getFullYear()} ? ${clock.year === sys.getFullYear()}`);

  console.log('');
  console.log('Done. Numbers above are steady-state on this machine.');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});