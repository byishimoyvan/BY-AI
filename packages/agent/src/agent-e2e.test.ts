/**
 * GENUINE end-to-end test of the agent loop. No simulation, no stubs for the
 * execution layer: it wires the REAL toolkit (filesystem/project/git/terminal),
 * the REAL PermissionService and the REAL MemoryApprovalService into a real
 * AgentRunner. Only the *reasoning* provider is scripted (a real provider needs
 * an API key), and every tool call it suggests is really executed and really
 * writes to disk. demoMode=false, so tools are executed for real.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { AgentRunner } from './AgentRunner';
import { MemoryAgentPersistence } from './persistence';
import { createToolkit } from '@by-ai-lab/tools';
import { PermissionService } from '@by-ai-lab/security';
import { MemoryApprovalService } from '@by-ai-lab/security';
import type { AIMessage, AIToolCall, AIProvider } from '@by-ai-lab/ai';

function scriptedProvider(toolCalls: Array<{ name: string; arguments: string }>): AIProvider {
  let calls = 0;
  const provider: AIProvider = {
    async generate(_messages: AIMessage[]) {
      calls += 1;
      // Call 1 is the plan request: return a parseable plan so the real
      // planner path runs first.
      if (calls === 1) {
        return {
          content: JSON.stringify({
            reasoning: 'scripted plan',
            steps: [
              { description: 'Write the main source file', tool: 'filesystem.write', dependencies: [] },
              { description: 'Verify the created file', tool: 'filesystem.read', dependencies: ['filesystem.write'] },
            ],
          }),
          contentHash: '',
          messages: _messages,
          toolCalls: [] as AIToolCall[],
        };
      }
      const idx = calls - 2;
      if (idx < toolCalls.length) {
        const call = toolCalls[idx];
        return {
          content: '',
          contentHash: '',
          messages: _messages,
          toolCalls: [{ id: `call_${calls}`, type: 'function', function: call }] as AIToolCall[],
        };
      }
      return { content: 'Project created successfully (E2E).', contentHash: '', messages: _messages, toolCalls: [] as AIToolCall[] };
    },
    async *stream() {},
    async embed() {
      return [];
    },
  };
  return provider;
}

describe('AgentRunner E2E (real tools, real approvals, real files)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byai-e2e-'));
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort cleanup
    }
  });

  it(
    'creates a real file via filesystem.write through the real toolkit (approval-gated)',
    async () => {
      const toolkit = createToolkit({
        workspaceRoot: dir,
        terminalEnabled: false,
        networkToolsEnabled: false,
      });
      const permission = new PermissionService();
      const approval = new MemoryApprovalService();
      const runner = new AgentRunner({
        db: new MemoryAgentPersistence(),
        registry: toolkit,
        provider: scriptedProvider([
          {
            name: 'filesystem.write',
            arguments: JSON.stringify({ path: 'hello-agent/hello.js', content: 'export function hello() { return "hello-agent"; }' }),
          },
        ]),
        permission,
        approval,
        workspaceRoot: dir,
        demoMode: false,
        maxIterations: 3,
        approvalWaitTimeoutMs: 15_000,
      });

const events: string[] = [];
      runner.on((e) => {
        events.push(e.type);
      });
      const poller = setInterval(async () => {
        const pending = await approval.findPendingForUser('e2e-user').catch(() => [] as Array<{ id: string }>);
        for (const rec of pending) {
          try {
            await approval.approve(rec.id, 'e2e-user');
          } catch {
            // ignore race
          }
        }
      }, 100);

      try {
        const res = await runner.run({
          userId: 'e2e-user',
          sessionId: 'e2e-session',
          goal: 'Create a Node.js HTTP server called hello-agent',
          maxIterations: 3,
        });

        expect(res.status).toBe('COMPLETED');
        expect(events).toContain('agent.started');
        expect(events).toContain('agent.plan_created');
        expect(events).toContain('approval.required');
        expect(events).toContain('approval.approved');
        expect(events).toContain('tool.completed');
        expect(events).toContain('agent.completed');
        expect(events).toContain('change_set');

        // The file really exists on disk now.
        const created = path.join(dir, 'hello-agent', 'hello.js');
        expect(fs.existsSync(created)).toBe(true);
        expect(fs.readFileSync(created, 'utf-8')).toContain('hello-agent');

        // The change-set was recorded with a real diff against the empty file.
        const trace = runner.lastTrace;
        expect(trace?.status).toBe('COMPLETED');
        expect(trace?.changeSets.length).toBeGreaterThan(0);
        expect(trace?.changeSets[0].created).toBe(true);
        expect(trace?.changeSets[0].diff).toContain('hello-agent');
      } finally {
        clearInterval(poller);
      }
    },
    30_000
  );

  it(
    'fails honestly when the agent tries to write outside the authorized workspace',
    async () => {
      const toolkit = createToolkit({
        workspaceRoot: dir,
        terminalEnabled: false,
        networkToolsEnabled: false,
      });
      const approval = new MemoryApprovalService();
      const runner = new AgentRunner({
        db: new MemoryAgentPersistence(),
        registry: toolkit,
        provider: scriptedProvider([
          {
            name: 'filesystem.write',
            arguments: JSON.stringify({ path: path.join(os.tmpdir(), 'byai-escape.txt'), content: 'x' }),
          },
        ]),
        permission: new PermissionService(),
        approval,
        workspaceRoot: dir,
        demoMode: false,
        maxIterations: 3,
        approvalWaitTimeoutMs: 15_000,
      });

      const events: string[] = [];
      runner.on((e) => {
        if (e.type !== 'agent.started' && e.type !== 'agent.plan_created') events.push(e.type);
      });

      const poller = setInterval(async () => {
        const pending = await approval.findPendingForUser('e2e-user').catch(() => [] as Array<{ id: string }>);
        for (const rec of pending) {
          try {
            await approval.approve(rec.id, 'e2e-user');
          } catch {
            // ignore race
          }
        }
      }, 100);

      try {
        await runner.run({
          userId: 'e2e-user',
          sessionId: 'e2e-session',
          goal: 'touch a file outside the workspace',
          maxIterations: 2,
        });

        // The write is rejected by PathSecurity inside the real toolkit, so the
        // agent reports the failure instead of faking success.
        expect(events).toContain('tool.failed');
        expect(fs.existsSync(path.join(os.tmpdir(), 'byai-escape.txt'))).toBe(false);
      } finally {
        clearInterval(poller);
      }
    },
    30_000
  );
});