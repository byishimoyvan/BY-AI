import { describe, it, expect } from 'vitest';
import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import {
  createShellExecutor,
  defaultShellKind,
  PowerShellExecutor,
  WindowsShellExecutor,
  runShellProcess,
} from './index';
import { CommandError } from '@by-ai-lab/security';
import { classifyCommand } from '@by-ai-lab/security';

function tempRoot(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'byai-exec-'));
}

function opts(root: string) {
  return {
    authorizedRoots: [root],
    timeoutMs: 15_000,
    outputLimitBytes: 10 * 1024,
  };
}

describe('PowerShellExecutor', () => {
  it('executes a command, capturing stdout and exit code', async () => {
    const root = await tempRoot();
    const exe = new PowerShellExecutor(opts(root));
    const res = await exe.execute({ command: 'Write-Output "hello-by"', cwd: root });
    expect(res.stdout.trim()).toBe('hello-by');
    expect(res.exitCode).toBe(0);
    expect(res.shell).toBe('powershell');
  });

  it('rejects a working directory outside the authorized roots', async () => {
    const root = await tempRoot();
    const outside = os.tmpdir();
    const exe = new PowerShellExecutor(opts(root));
    await expect(exe.execute({ command: 'pwd', cwd: outside })).rejects.toMatchObject({
      code: 'PATH_NOT_AUTHORIZED',
    });
  });

  it('enforces a timeout', async () => {
    const root = await tempRoot();
    const exe = new PowerShellExecutor({ ...opts(root), timeoutMs: 800 });
    await expect(
      exe.execute({ command: 'Start-Sleep -Seconds 5', cwd: root, timeoutMs: 800 })
    ).rejects.toBeInstanceOf(CommandError);
  }, 20_000);

  it('caps output to the configured limit', async () => {
    const root = await tempRoot();
    const exe = new PowerShellExecutor({ ...opts(root), outputLimitBytes: 128 });
    const res = await exe.execute({ command: '1..10000 | ForEach-Object { $_ }', cwd: root });
    expect(res.stdout.length).toBeLessThanOrEqual(128);
    expect(res.stdout.length).toBeGreaterThan(0);
  });
});

describe('WindowsShellExecutor', () => {
  it('executes a CMD command, capturing stdout and exit code', async () => {
    const root = await tempRoot();
    const exe = new WindowsShellExecutor(opts(root));
    const res = await exe.execute({ command: 'echo hello-by-cmd', cwd: root });
    expect(res.stdout).toContain('hello-by-cmd');
    expect(res.exitCode).toBe(0);
    expect(res.shell).toBe('cmd');
  });

  it('rejects a working directory outside the authorized roots', async () => {
    const root = await tempRoot();
    const outside = os.tmpdir();
    const exe = new WindowsShellExecutor(opts(root));
    await expect(exe.execute({ command: 'cd', cwd: outside })).rejects.toMatchObject({
      code: 'PATH_NOT_AUTHORIZED',
    });
  });
});

describe('factory + runShellProcess', () => {
  it('creates an executor by kind', async () => {
    const root = await tempRoot();
    const exe = createShellExecutor('cmd', opts(root));
    expect(exe.kind).toBe('cmd');
  });

  it('defaultShellKind resolves without throwing', async () => {
    const kind = await defaultShellKind();
    expect(['powershell', 'cmd']).toContain(kind);
  });

  it('runShellProcess captures stderr and non-zero exit codes', async () => {
    const root = await tempRoot();
    const res = await runShellProcess({
      commandLine: 'node -e "console.error(\\"boom\\"); process.exit(3)"',
      cwd: root,
    });
    expect(res.exitCode).toBe(3);
    expect(res.stderr).toContain('boom');
  });
});

describe('secret + policy integration (Phase 3 regression)', () => {
  it('commands still pass the shared CommandPolicy classifiers', async () => {
    const root = await tempRoot();
    const exe = new PowerShellExecutor(opts(root));
    const safe = classifyCommand('Get-NetTCPConnection');
    expect(safe.category).toBe('SAFE');
    const blocked = classifyCommand('Remove-NetFirewallRule -Name x');
    expect(blocked.category).toBe('BLOCKED');
    const req = classifyCommand('npm install');
    expect(req.category).toBe('APPROVAL_REQUIRED');

    const res = await exe.execute({ command: 'Get-Location', cwd: root });
    expect(res.exitCode).toBe(0);
  });
});