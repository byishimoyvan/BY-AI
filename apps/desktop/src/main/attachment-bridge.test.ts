import { describe, it, expect, vi } from 'vitest';
import type { BYAIRuntime } from '@by-ai-lab/runtime';
import { AgentBridge, type AttachmentRef } from './agent-bridge';

// Same hermetic strategy as agent-bridge.test.ts: the bridge imports
// './views', './boot-log' and './attachment-store', none of which run code at
// import time that these tests need. The attachment store is replaced with a
// fake whose records point at a fixed stored path, so the assertion proves the
// bridge resolves paths from the store and never from the renderer.
vi.mock('./views', () => ({ summarizeToolResult: () => 'summary' }));
vi.mock('./boot-log', () => ({ pushBootLog: () => undefined }));
vi.mock('./attachment-store', () => ({
  attachmentManager: () => ({
    get: async (id: string) =>
      id === ATTACHMENT_ID
        ? {
            id,
            originalName: 'report.pdf',
            storedPath: 'C:\\water\\attachments\\stored\\report.pdf',
          }
        : null,
  }),
}));

const ATTACHMENT_ID = '0123456789abcdef';

function makeRuntime() {
  const run = vi.fn(async (_request: { goal: string }) => ({
    taskId: 'task_attach',
    status: 'COMPLETED',
    response: 'the agent answered',
    iterations: 1,
  }));
  const runtime = {
    connectAgent: vi.fn(async () => ({ ok: true })),
    localUserId: 'local-user',
    agentMode: 'GENERAL',
    config: { maxAgentIterations: 4 },
    agent: { on: vi.fn(), run },
    approval: { approve: vi.fn(), reject: vi.fn() },
  } as unknown as BYAIRuntime;
  return { runtime, run };
}

function makeBridge(runtime: BYAIRuntime) {
  return new AgentBridge(runtime, () => undefined);
}

describe('Phase 73: an attached file always takes the heavy path', () => {
  it('a local-sounding question is NOT answered locally when a file is attached', async () => {
    const { runtime, run } = makeRuntime();
    const bridge = makeBridge(runtime);

    const attachments: AttachmentRef[] = [{ id: ATTACHMENT_ID, name: 'report.pdf' }];
    const result = await bridge.send('What time is it?', 'GENERAL', attachments);

    expect(result.ok).toBe(true);
    expect(result.taskId).toBe('task_attach');
    // The whole point: a file message must reach the model.
    expect(runtime.connectAgent).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('the agent goal names the stored file and forbids executing it', async () => {
    const { runtime, run } = makeRuntime();
    const bridge = makeBridge(runtime);

    const attachments: AttachmentRef[] = [{ id: ATTACHMENT_ID, name: 'report.pdf' }];
    await bridge.send('Summarize the report', 'GENERAL', attachments);

    const goal: string = run.mock.calls[0][0].goal;
    expect(goal).toContain('Summarize the report');
    expect(goal).toContain('Attached file');
    expect(goal).toContain('report.pdf');
    // The path comes from the store, never from the renderer: the name the
    // renderer supplied is not a path and the store's path is the one shown.
    expect(goal).toContain('stored\\report.pdf');
    expect(goal).toContain('do not execute');
  });

  it('a renderer id the store does not know leaves the goal unchanged', async () => {
    const { runtime, run } = makeRuntime();
    const bridge = makeBridge(runtime);

    const attachments: AttachmentRef[] = [{ id: 'ffffffffffffffff', name: 'ghost.bin' }];
    await bridge.send('What is in this file?', 'GENERAL', attachments);

    expect(run).toHaveBeenCalledTimes(1);
    const goal: string = run.mock.calls[0][0].goal;
    expect(goal).toBe('What is in this file?');
  });

  it('no attachments keeps the Phase 72 local gate intact', async () => {
    const { runtime, run } = makeRuntime();
    const bridge = makeBridge(runtime);

    const result = await bridge.send('What time is it?', 'GENERAL');
    expect(result.ok).toBe(true);
    expect(run).not.toHaveBeenCalled();
  });
});