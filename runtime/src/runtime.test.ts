import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { MemoryApprovalService } from '@by-ai-lab/security';
import { ShellExecutor, ShellKind, ShellResult } from '@by-ai-lab/executor';
import { StateStore } from './state';
import { ControlledTerminal, TerminalCommandError } from './terminal';
import { ProjectManager } from './project-manager';
import { Scheduler } from './scheduler';
import { RuntimeLogger } from './logging';

class FakeExecutor implements ShellExecutor {
  kind: ShellKind = 'powershell';
  called: string[] = [];
  async execute(req: { command: string; cwd: string; timeoutMs?: number }): Promise<ShellResult> {
    this.called.push(req.command);
    return {
      shell: this.kind,
      command: req.command,
      cwd: req.cwd,
      stdout: 'ok',
      stderr: '',
      exitCode: 0,
      durationMs: 1,
      truncated: false,
      timedOut: false,
    };
  }
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'byai-runtime-test-'));
}

function makeTerminal(options: { workspaceRoot: string; executor?: FakeExecutor; autoApproveSafe?: boolean }) {
  const executor = options.executor ?? new FakeExecutor();
  const approval = new MemoryApprovalService();
  const terminal = new ControlledTerminal({
    executor,
    approval,
    userId: 'test-user',
    workspaceRoot: options.workspaceRoot,
    logger: new RuntimeLogger(path.join(options.workspaceRoot, 'logs'), {
      maxLogSize: 1024 * 1024,
      maxLogFiles: 2,
      retentionDays: 1,
    }),
    policy: { autoApproveSafe: options.autoApproveSafe ?? true },
  });
  return { terminal, executor, approval };
}

describe('StateStore', () => {
  const dir = makeTempDir();
  let file = '';

  beforeEach(() => {
    file = path.join(dir, `state-${Math.random().toString(36).slice(2)}.json`);
  });

  it('persists and reloads values', () => {
    const s1 = new StateStore(file);
    s1.set('hello', { a: 1, b: 'x' });
    const s2 = new StateStore(file);
    expect(s2.get('hello', null)).toEqual({ a: 1, b: 'x' });
  });

  it('uses the fallback when a key is missing', () => {
    const s = new StateStore(file);
    expect(s.get('missing', 'fallback')).toBe('fallback');
  });

  it('handles a corrupt file gracefully', () => {
    fs.writeFileSync(file, '{not json');
    const s = new StateStore(file);
    expect(s.get('anything', 'safe')).toBe('safe');
  });
});

describe('ControlledTerminal', () => {
  const workspaceRoot = makeTempDir();

  it('runs SAFE commands without approval', async () => {
    const { terminal, executor } = makeTerminal({ workspaceRoot });
    const result = await terminal.execute({ command: 'git status', cwd: workspaceRoot });
    expect(result.category).toBe('SAFE');
    expect(result.approved).toBe(true);
    expect(executor.called).toEqual(['git status']);
  });

  it('refuses BLOCKED commands without running them', async () => {
    const { terminal, executor } = makeTerminal({ workspaceRoot });
    await expect(
      terminal.execute({ command: 'remove-item -recurse C:\\x', cwd: workspaceRoot })
    ).rejects.toThrow(TerminalCommandError);
    await expect(
      terminal.execute({ command: 'remove-item -recurse C:\\x', cwd: workspaceRoot })
    ).rejects.toMatchObject({ code: 'COMMAND_BLOCKED' });
    expect(executor.called).toEqual([]);
  });

  it('does not run unknown commands when the user rejects approval', async () => {
    const { terminal, executor, approval } = makeTerminal({ workspaceRoot });
    const result = await terminal.execute(
      { command: 'npm publish --dry-run', cwd: workspaceRoot, reason: 'test' },
      async (ap) => {
        expect(ap.status).toBe('PENDING');
        await expect(approval.getOrThrow(ap.id)).resolves.toMatchObject({ status: 'PENDING' });
        return 'REJECTED';
      }
    );
    expect(result.approved).toBe(false);
    expect(executor.called).toEqual([]);
  });

  it('runs unknown commands after the user approves', async () => {
    const { terminal, executor } = makeTerminal({ workspaceRoot });
    const result = await terminal.execute(
      { command: 'npm publish --dry-run', cwd: workspaceRoot, reason: 'test' },
      async () => 'APPROVED'
    );
    expect(result.approved).toBe(true);
    expect(result.category).toBe('APPROVAL_REQUIRED');
    expect(result.approvalId).toBeDefined();
    expect(executor.called).toEqual(['npm publish --dry-run']);
  });

  it('flags DANGEROUS commands with a warning and still requires approval', async () => {
    const { terminal, executor } = makeTerminal({ workspaceRoot });
    const result = await terminal.execute(
      { command: 'taskkill /F /PID 1234', cwd: workspaceRoot, reason: 'kill stuck process' },
      async () => 'APPROVED'
    );
    expect(result.category).toBe('DANGEROUS');
    expect(result.warn).toBe(true);
    expect(result.approved).toBe(true);
    expect(executor.called).toEqual(['taskkill /F /PID 1234']);
  });

  it('rejects execution outside the workspace', async () => {
    const { terminal, executor } = makeTerminal({ workspaceRoot });
    await expect(
      terminal.execute({ command: 'git status', cwd: 'C:\\Windows' })
    ).rejects.toThrow();
    expect(executor.called).toEqual([]);
  });
});

describe('ProjectManager', () => {
  it('creates a node project, then lists and inspects it', async () => {
    const root = makeTempDir();
    const pm = new ProjectManager(root);
    const created = await pm.create({ name: 'hello-by', template: 'node' });
    expect(created.files).toContain('package.json');
    expect(fs.existsSync(path.join(created.path, 'src', 'index.js'))).toBe(true);

    const listed = await pm.list();
    expect(listed.map((p) => p.name)).toContain('hello-by');

    const inspected = await pm.inspect('hello-by');
    expect(inspected.hasPackageJson).toBe(true);
    expect(inspected.scripts).toContain('test');
    expect(inspected.fileList).toContain('README.md');
  });

  it('rejects creating the same project twice', async () => {
    const root = makeTempDir();
    const pm = new ProjectManager(root);
    await pm.create({ name: 'dup' });
    await expect(pm.create({ name: 'dup' })).rejects.toMatchObject({ code: 'PROJECT_EXISTS' });
  });

  it('blocks traversal project names', async () => {
    const root = makeTempDir();
    const pm = new ProjectManager(root);
    await expect(pm.create({ name: '..' })).rejects.toBeTruthy();
  });
});

describe('Scheduler', () => {
  it('runs a job now and persists its outcome', async () => {
    const dir = makeTempDir();
    const state = new StateStore(path.join(dir, 'state.json'));
    const scheduler = new Scheduler(state, new RuntimeLogger(path.join(dir, 'logs'), { maxLogSize: 1024, maxLogFiles: 1, retentionDays: 1 }), 5_000);
    const job = scheduler.add({ name: 'job-a', intervalSec: 60, taskType: 'command', command: 'echo hi' });

    let runs = 0;
    const handlers = { onRun: async () => { runs += 1; } };
    await scheduler.runNow(job.id, handlers);

    expect(runs).toBe(1);
    const after = scheduler.get(job.id);
    expect(after?.runCount).toBe(1);
    expect(after?.lastStatus).toBe('OK');
    expect(after?.lastRunAt).not.toBeNull();
  });

  it('does not allow intervals under the minimum', () => {
    const dir = makeTempDir();
    const scheduler = new Scheduler(new StateStore(path.join(dir, 's.json')), new RuntimeLogger(path.join(dir, 'l'), { maxLogSize: 1024, maxLogFiles: 1, retentionDays: 1 }), 5_000);
    expect(() => scheduler.add({ name: 'too-fast', intervalSec: 1, taskType: 'command', command: 'x' })).toThrow(
      /Minimum interval/
    );
  });
});