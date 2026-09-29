import { describe, it, expect, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { BYAIRuntime } from '@by-ai-lab/runtime';
import { AgentBridge } from './agent-bridge';
import type { DesktopEvent } from '../shared/contract';

// The bridge pulls in './views', './boot-log' and './attachment-store', which
// load Electron and touch the filesystem at import time. None is involved in
// the routing decision, so they are stubbed to keep this test hermetic and
// Electron-free.
vi.mock('./views', () => ({ summarizeToolResult: () => 'summary' }));
vi.mock('./boot-log', () => ({ pushBootLog: () => undefined }));
vi.mock('./attachment-store', () => ({ attachmentManager: () => ({ get: async () => null }) }));

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

interface FakeRuntime {
  // The spies are narrowed to the mock API used by the assertions below.
  runtime: BYAIRuntime;
  connectAgent: any;
  run: any;
  on: any;
}

/**
 * A runtime whose model layer is instrumented, so a test can prove a local
 * question never reaches it. `run` and `connectAgent` are spies that FAIL the
 * test if the fast path touches them.
 */
function makeRuntime(runImpl?: () => Promise<unknown>): FakeRuntime {
  const connectAgent = vi.fn(async () => ({ ok: true }));
  const on = vi.fn();
  const run = vi.fn(
    runImpl ??
      (async () => ({
        taskId: 'task_1',
        status: 'COMPLETED',
        response: 'the agent answered',
        iterations: 1,
      }))
  );

  const runtime = {
    connectAgent,
    localUserId: 'local-user',
    agentMode: 'GENERAL',
    config: { maxAgentIterations: 4 },
    agent: { on, run },
    approval: {
      approve: vi.fn(async () => undefined),
      reject: vi.fn(async () => undefined),
    },
  } as unknown as BYAIRuntime;

  return { runtime, connectAgent, run, on };
}

function makeBridge(fake: FakeRuntime) {
  const events: DesktopEvent[] = [];
  const bridge = new AgentBridge(fake.runtime, (e) => events.push(e));
  return { bridge, events };
}

const LOCAL_QUESTIONS: Array<[string, RegExp]> = [
  ['What time is it?', /\d{1,2}:\d{2}/],
  ["What's today's date?", /\d{4}/],
  ['What day is today?', /(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)/i],
  ['hello', /hello|hi|good (morning|afternoon|evening)/i],
  ['2 + 2', /4/],
];

describe('Phase 72: the desktop fast path never reaches the model', () => {
  // One warm-up call so timing excludes first-call JIT and module loading. The
  // measured per-request latency is what matters, not the one-time cold start.
  it('warms up the routing path', async () => {
    const fake = makeRuntime();
    const { bridge } = makeBridge(fake);
    expect((await bridge.send('What time is it?', 'GENERAL')).ok).toBe(true);
  });

  it.each(LOCAL_QUESTIONS)('answers %j without connecting or running the agent', async (q, pattern) => {
    const fake = makeRuntime();
    const { bridge, events } = makeBridge(fake);

    const started = performance.now();
    const result = await bridge.send(q, 'GENERAL');
    const elapsed = performance.now() - started;

    expect(result.ok).toBe(true);
    expect(result.response).toMatch(pattern);
    expect(elapsed, `${q} took ${elapsed.toFixed(1)}ms`).toBeLessThan(100);

    // The whole point: no model connection, no agent run, no task.
    expect(fake.connectAgent, `${q} must not call connectAgent()`).not.toHaveBeenCalled();
    expect(fake.run, `${q} must not call agent.run()`).not.toHaveBeenCalled();

    // The renderer only knows the existing events, so the answer arrives through
    // them and persists like any other reply.
    const types = events.map((e) => e.type);
    expect(types).toContain('agent.completed');
    const completed = events.find((e) => e.type === 'agent.completed') as Extract<
      DesktopEvent,
      { type: 'agent.completed' }
    >;
    expect(completed.status).toBe('COMPLETED');
    expect(completed.response).toBe(result.response);
    expect(completed.iterations).toBe(0);
  });

  it('a local question works while a long agent task is still running', async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const fake = makeRuntime(async () => {
      await gate;
      return { taskId: 'task_slow', status: 'COMPLETED', response: 'slow answer', iterations: 1 };
    });
    const { bridge } = makeBridge(fake);

    const heavy = bridge.send('Write a detailed design document for the payment service', 'GENERAL');
    await tick();

    // The agent is now busy. A local question must still be instant.
    const local = await bridge.send('What time is it?', 'GENERAL');
    expect(local.ok).toBe(true);
    expect(local.response).toMatch(/\d{1,2}:\d{2}/);
    expect(fake.run).toHaveBeenCalledTimes(1); // only the heavy one

    release!();
    const heavyResult = await heavy;
    expect(heavyResult.ok).toBe(true);
    expect(heavyResult.taskId).toBe('task_slow');
  });

  it('a heavy question still goes through the agent unchanged', async () => {
    const fake = makeRuntime();
    const { bridge, events } = makeBridge(fake);

    const result = await bridge.send('Explain how a database index works', 'GENERAL');
    expect(fake.connectAgent).toHaveBeenCalledTimes(1);
    expect(fake.run).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    expect(result.response).toBe('the agent answered');
    expect(result.taskId).toBe('task_1');
    // The heavy path must NOT emit a local completion.
    expect(events.filter((e) => e.type === 'agent.completed')).toHaveLength(0);
  });

  it('a local answer is free of routing and model vocabulary', async () => {
    const fake = makeRuntime();
    const { bridge } = makeBridge(fake);
    for (const [q] of LOCAL_QUESTIONS) {
      const result = await bridge.send(q, 'GENERAL');
      const lower = (result.response ?? '').toLowerCase();
      for (const banned of ['router', 'model', 'ollama', 'latency', 'qwen', 'request id', 'ms']) {
        expect(lower, `"${q}" leaked "${banned}"`).not.toContain(banned);
      }
      expect(result.response).not.toMatch(/\b\d+\s*ms\b/i);
      expect(result.response).not.toMatch(/127\.0\.0\.1|localhost|https?:\/\//i);
    }
  });

  it('a local answer is not blocked by a second concurrent local send', async () => {
    const fake = makeRuntime();
    const { bridge } = makeBridge(fake);
    const results = await Promise.all([
      bridge.send('What time is it?', 'GENERAL'),
      bridge.send('2 + 2', 'GENERAL'),
      bridge.send('hello', 'GENERAL'),
    ]);
    for (const r of results) expect(r.ok).toBe(true);
    expect(fake.run).not.toHaveBeenCalled();
  });

  it('an empty message is rejected before anything is touched', async () => {
    const fake = makeRuntime();
    const { bridge } = makeBridge(fake);
    expect((await bridge.send('   ', 'GENERAL')).ok).toBe(false);
    expect(fake.connectAgent).not.toHaveBeenCalled();
    expect(fake.run).not.toHaveBeenCalled();
  });

  it('an unknown mode is rejected before anything is touched', async () => {
    const fake = makeRuntime();
    const { bridge } = makeBridge(fake);
    const result = await bridge.send('What time is it?', 'nope' as never);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('Unknown mode');
    expect(fake.connectAgent).not.toHaveBeenCalled();
  });

  it('STOP on an idle bridge says there is nothing to stop', () => {
    const fake = makeRuntime();
    const { bridge } = makeBridge(fake);
    expect(bridge.cancel().ok).toBe(false);
  });
});

