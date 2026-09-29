import { describe, it, expect } from 'vitest';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { createTerminalTool } from './terminal-tool';

const root = path.join(os.tmpdir(), 'byai-term-test');

function ctx() {
  return {
    userId: 'tester',
    sessionId: 's',
    workspace: root,
    authorizedDirectories: [root],
    authorizedEnvironments: [] as string[],
  };
}

describe('createTerminalTool', () => {
  it('returns stdout, stderr, exitCode and durationMs for a successful command', async () => {
    fs.mkdirSync(root, { recursive: true });
    const tool = createTerminalTool({ workspaceRoot: root, enabled: true, timeoutMs: 10_000 });
    const res = await tool.executor({ command: 'echo hi', cwd: '.' }, ctx() as never);
    expect(res.stdout.trim()).toBe('hi');
    expect(res.exitCode).toBe(0);
    expect(res.durationMs).toBeGreaterThanOrEqual(0);
    expect(res.category).toBe('SAFE');
  });

  it('reports a non-zero exit code for a failing command', async () => {
    fs.mkdirSync(root, { recursive: true });
    const tool = createTerminalTool({ workspaceRoot: root, enabled: true, timeoutMs: 10_000 });
    const res = await tool.executor({ command: 'node -e "process.exit(3)"', cwd: '.' }, ctx() as never);
    expect(res.exitCode).toBe(3);
    expect(res.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('refuses BLOCKED commands before reaching the shell', async () => {
    fs.mkdirSync(root, { recursive: true });
    const tool = createTerminalTool({ workspaceRoot: root, enabled: true, timeoutMs: 10_000 });
    await expect(tool.executor({ command: 'Remove-Item -Recurse x', cwd: '.' }, ctx() as never)).rejects.toThrow(
      /blocked by policy/
    );
  });

  it('rejects commands outside the authorized workspace', async () => {
    fs.mkdirSync(root, { recursive: true });
    const tool = createTerminalTool({ workspaceRoot: root, enabled: true, timeoutMs: 10_000 });
    await expect(tool.executor({ command: 'echo hi', cwd: '..' }, ctx() as never)).rejects.toThrow(
      /outside authorized workspace/
    );
  });

  it('throws when the terminal is disabled', async () => {
    const tool = createTerminalTool({ workspaceRoot: root, enabled: false });
    await expect(tool.executor({ command: 'echo hi', cwd: '.' }, ctx() as never)).rejects.toThrow(
      /TERMINAL NOT ENABLED/
    );
  });
});