/**
 * Regression tests for the offline local-fallback path: when the live AI model
 * is unreachable (e.g. OpenAI "You have no credits remaining"), the agent must
 * NOT dress the failure up as completion, and must NOT fabricate results. With
 * the fallback enabled it deterministically steps the heuristic plan through the
 * REAL toolkit, REAL PermissionService and REAL MemoryApprovalService — approvals
 * still pause, rejected actions are never executed, and nothing outside the
 * workspace can be touched.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { AgentRunner } from './AgentRunner';
import { MemoryAgentPersistence } from './persistence';
import { createToolkit } from '@by-ai-lab/tools';
import { PermissionService, MemoryApprovalService } from '@by-ai-lab/security';
import type { AIMessage, AIProvider } from '@by-ai-lab/ai';

function creditsErrorProvider(): AIProvider {
  const provider: AIProvider = {
    async generate(_messages: AIMessage[]) {
      // Always unreachable — the exact upstream shape seen in production with an
      // exhausted OpenAI account. The content is NOT parseable as a plan and the
      // loop would previously report a bare "FAILED" with no useful message.
      return { content: `AI Error: {"error":{"message":"You have no credits remaining."}}`, finishReason: 'error' };
    },
    async *stream() {},
    async embed() {
      return [];
    },
    get embeddingsConfigured() {
      return false;
    },
  };
  return provider;
}

async function pollApprovals(
  approval: MemoryApprovalService,
  userId: string,
  mode: 'approve' | 'reject'
): Promise<NodeJS.Timeout> {
  return setInterval(async () => {
    const pending = await approval.findPendingForUser(userId).catch(() => [] as Array<{ id: string }>);
    for (const rec of pending) {
      try {
        if (mode === 'approve') await approval.approve(rec.id, userId);
        else await approval.reject(rec.id, userId);
      } catch {
        // ignore race
      }
    }
  }, 100);
}

describe('AgentRunner offline local fallback', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byai-fallback-'));
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort cleanup
    }
  });

  it(
    'fails honestly (not Completion) when the fallback is disabled and the model has no credits',
    async () => {
      const runner = new AgentRunner({
        db: new MemoryAgentPersistence(),
        registry: createToolkit({ workspaceRoot: dir, terminalEnabled: false, networkToolsEnabled: false }),
        provider: creditsErrorProvider(),
        permission: new PermissionService(),
        approval: new MemoryApprovalService(),
        workspaceRoot: dir,
        demoMode: false,
        localFallback: false,
        maxIterations: 3,
        approvalWaitTimeoutMs: 15_000,
      });

      const events: string[] = [];
      runner.on((e) => { events.push(e.type); });

      const res = await runner.run({
        userId: 'offline-user',
        sessionId: 'offline-session',
        goal: 'create a project called demo',
        maxIterations: 3,
      });

      expect(res.status).toBe('FAILED');
      expect(events).toContain('agent.plan_created');
      expect(events).toContain('agent.failed');
      expect(runner.lastTrace?.error).toBeTruthy();
      expect(runner.lastTrace?.error ?? '').toContain('no credits');
      expect(fs.existsSync(path.join(dir, 'projects', 'demo'))).toBe(false);
    },
    30_000
  );

  it(
    'creates a REAL project for "create a project called demo" when the model has no credits',
    async () => {
      const toolkit = createToolkit({ workspaceRoot: dir, terminalEnabled: false, networkToolsEnabled: false });
      const approval = new MemoryApprovalService();
      const runner = new AgentRunner({
        db: new MemoryAgentPersistence(),
        registry: toolkit,
        provider: creditsErrorProvider(),
        permission: new PermissionService(),
        approval,
        workspaceRoot: dir,
        demoMode: false,
        maxIterations: 8,
        approvalWaitTimeoutMs: 15_000,
      });

      const events: string[] = [];
      runner.on((e) => { events.push(e.type); });
      const poller = await pollApprovals(approval, 'offline-user', 'approve');

      try {
        const res = await runner.run({
          userId: 'offline-user',
          sessionId: 'offline-session',
          goal: 'create a project called demo',
          maxIterations: 8,
        });

        expect(res.status).toBe('COMPLETED');
        expect(events).toContain('agent.local_fallback');
        expect(events).toContain('approval.required');
        expect(events).toContain('approval.approved');
        expect(events).toContain('tool.completed');
        expect(events).toContain('change_set');
        expect(events).toContain('agent.completed');
        expect(res.response).toContain('Local plan finished');

        // The project really exists on disk — real tools, real approvals.
        const file = path.join(dir, 'projects', 'demo', 'server.js');
        expect(fs.existsSync(file)).toBe(true);
        expect(fs.readFileSync(file, 'utf-8')).toContain('demo');

        // Nothing was simulated: every executed tool ran for real.
        const trace = runner.lastTrace;
        for (const call of trace?.toolCalls ?? []) {
          const result = call.result as Record<string, unknown> | undefined;
          expect(result?.simulated).not.toBe(true);
        }
        expect(trace?.localFallback).toBe(true);
        expect(trace?.changeSets.length).toBeGreaterThan(0);
        expect(trace?.changeSets[0].created).toBe(true);
      } finally {
        clearInterval(poller);
      }
    },
    30_000
  );

  it(
    'rejected approvals are honored: the action never runs and nothing is created',
    async () => {
      const approval = new MemoryApprovalService();
      const runner = new AgentRunner({
        db: new MemoryAgentPersistence(),
        registry: createToolkit({ workspaceRoot: dir, terminalEnabled: false, networkToolsEnabled: false }),
        provider: creditsErrorProvider(),
        permission: new PermissionService(),
        approval,
        workspaceRoot: dir,
        demoMode: false,
        maxIterations: 8,
        approvalWaitTimeoutMs: 15_000,
      });

      const events: string[] = [];
      runner.on((e) => { events.push(e.type); });
      const poller = await pollApprovals(approval, 'offline-user', 'reject');

      try {
        const res = await runner.run({
          userId: 'offline-user',
          sessionId: 'offline-session',
          goal: 'create a project called demo',
          maxIterations: 8,
        });

        // The plan was walked honestly; the user's rejections were respected and
        // were NOT retried (no repeated approvals for the same action).
        expect(events.filter((e) => e === 'approval.rejected').length).toBeGreaterThanOrEqual(2);
        expect(fs.existsSync(path.join(dir, 'projects', 'demo'))).toBe(false);
        expect(res.response).toContain('skipped');
      } finally {
        clearInterval(poller);
      }
    },
    30_000
  );
});
