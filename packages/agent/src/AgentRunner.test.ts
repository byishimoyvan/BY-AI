import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AgentRunner, AgentRunnerConfig } from './AgentRunner';
import { heuristicPlan } from './heuristic-planner';
import type { AIMessage, AIToolCall, AIProvider } from '@by-ai-lab/ai';

function makeProvider(opts: { content?: string; throws?: Error } = {}) {
  const provider: AIProvider = {
    async generate(messages: AIMessage[]) {
      if (opts.throws) throw opts.throws;
      return { content: opts.content ?? 'Done.', contentHash: '', messages, toolCalls: [] as AIToolCall[] };
    },
    async *stream() {},
    async embed() {
      return [];
    },
  };
  return provider;
}

function makeConfig(overrides: Partial<AgentRunnerConfig> = {}): AgentRunnerConfig {
  const provider = makeProvider();
  return {
    db: {} as never,
    registry: {
      list: () => [],
      get: () => undefined,
      isEnabled: () => true,
      validateInput: (id: string, input: unknown) => input,
      execute: async () => ({}),
      register: () => 0,
      disable: () => 0,
    } as never,
    provider,
    permission: {
      isSafe: () => true,
      risk: () => 'SAFE',
      riskLevel: () => 'SAFE' as never,
      assertAuthorized: async () => {},
      isBlocked: () => false,
    } as never,
    approval: {
      get: async () => undefined,
      getOrThrow: async () => ({ status: 'APPROVED' }),
      isPending: () => false,
    } as never,
    workspaceRoot: 'C:\\Users\\Lenovo\\Desktop\\BY AI\\workspace',
    demoMode: true,
    maxIterations: 3,
    ...overrides,
  };
}

describe('AgentRunner', () => {
  let events: Array<string>;

  beforeEach(() => {
    events = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds a heuristic plan when the provider returns no tool calls', async () => {
    const runner = new AgentRunner(makeConfig());
    runner.on((e) => {
      events.push(e.type);
    });
    const res = await runner.run({
      userId: 'u1',
      sessionId: 's1',
      goal: 'Create a Node.js HTTP server called hello-agent',
      maxIterations: 3,
    });
    expect(res.status).toBe('COMPLETED');
    expect(res.response).toBeTruthy();
    expect(events).toContain('agent.completed');
    const plan = heuristicPlan('Create a Node.js HTTP server called hello-agent');
    expect(plan.steps.length).toBeGreaterThan(0);
  });

  it('emits agent.failed when the provider throws', async () => {
    const runner = new AgentRunner(
      makeConfig({ provider: makeProvider({ throws: new Error('network down') }) })
    );
    runner.on((e) => {
      events.push(e.type);
    });
    const res = await runner.run({
      userId: 'u1',
      sessionId: 's1',
      goal: 'Create a Node.js HTTP server called hello-agent',
      maxIterations: 3,
    });
    expect(res.status).toBe('FAILED');
    expect(events).toContain('agent.failed');
  });

  it('does NOT report COMPLETED when the provider returns an AI error (finishReason: error)', async () => {
    // First invoke = the loop's tool-call round (demoMode=true skips the
    // planner provider call). Return an upstream error: the agent must FAIL.
    let calls = 0;
    const provider: AIProvider = {
      async generate(_messages: AIMessage[]) {
        calls += 1;
        if (calls === 1) {
          return {
            content: 'AI Error: {"error":{"code":"credit_balance_exhausted"}}',
            contentHash: '',
            messages: _messages,
            finishReason: 'error',
          };
        }
        return { content: 'Done.', contentHash: '', messages: _messages, toolCalls: [] as AIToolCall[] };
      },
      async *stream() {},
      async embed() {
        return [];
      },
    };
    const runner = new AgentRunner(makeConfig({ provider }));
    let failed = false;
    runner.on((e) => {
      if (e.type === 'agent.failed') failed = true;
      else events.push(e.type);
    });
    const res = await runner.run({
      userId: 'u1',
      sessionId: 's1',
      goal: 'Create a Node.js HTTP server called hello-agent',
      maxIterations: 3,
    });
    expect(res.status).toBe('FAILED');
    expect(failed).toBe(true);
    expect(events).not.toContain('agent.completed');
  });

  it('enters FIXING after a failed tool and emits agent.fixed once the same tool succeeds', async () => {
    // Scripted provider: call 1 asks for a tool that will fail, call 2 retries the
    // same tool, call 3 finishes without tool calls. (demoMode=true skips planner.)
    let calls = 0;
    const provider: AIProvider = {
      async generate() {
        calls += 1;
        if (calls === 1) {
          return {
            content: '',
            contentHash: '',
            messages: [],
            toolCalls: [
              { id: 'c1', type: 'function', function: { name: 'filesystem.write', arguments: '{"path":"x","content":"y"}' } },
            ] as AIToolCall[],
          };
        }
        if (calls === 2) {
          return {
            content: '',
            contentHash: '',
            messages: [],
            toolCalls: [
              { id: 'c2', type: 'function', function: { name: 'filesystem.write', arguments: '{"path":"x","content":"y"}' } },
            ] as AIToolCall[],
          };
        }
        return { content: 'Fixed it.', contentHash: '', messages: [], toolCalls: [] as AIToolCall[] };
      },
      async *stream() {},
      async embed() {
        return [];
      },
    };

    const runner = new AgentRunner(
      makeConfig({
        provider,
        registry: {
          list: () => [
            { id: 'filesystem.write', name: 'Write', description: 'write', category: 'fs', risk: 'SAFE',
              inputSchema: { shape: { path: {}, content: {} } } } as never,
          ],
          get: (id: string) => (id === 'filesystem.write' ? { id } : undefined) as never,
          isEnabled: () => true,
          validateInput: (id: string, input: unknown) => input,
          execute: async (id: string) => {
            if (id === 'filesystem.write' && calls === 1) throw new Error('disk full');
            return { success: true, created: true, path: 'x', diff: '+y' };
          },
          register: () => 0,
          disable: () => 0,
        } as never,
      })
    );
    const seen: Array<string> = [];
    let fixing: Array<string> = [];
    runner.on((e) => {
      seen.push(e.type);
      if (e.type === 'agent.fixing') fixing.push(e.error);
    });
    const res = await runner.run({
      userId: 'u1',
      sessionId: 's1',
      goal: 'fix the file',
      maxIterations: 3,
    });
    expect(res.status).toBe('COMPLETED');
    expect(seen).toContain('agent.fixing');
    expect(seen).toContain('agent.fixed');
    expect(fixing.join('|')).toContain('disk full');
    const lastTrace = runner.lastTrace;
    expect(lastTrace).not.toBeNull();
    expect(lastTrace?.status).toBe('COMPLETED');
  });

  it('exercises the heuristic planner for a server-creation goal', () => {
    const plan = heuristicPlan('Create a Node.js HTTP server called hello-agent');
    expect(plan.steps.length).toBeGreaterThan(0);
    const descriptions = plan.steps.map((s) => s.description).join(' | ');
    expect(plan.steps.some((s) => s.tool === 'project.create')).toBe(true);
    expect(descriptions.toLowerCase()).toMatch(/create|server|node/);
  });
});
