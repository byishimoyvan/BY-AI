import { spawn } from 'child_process';
import { CommandError } from '@by-ai-lab/security';
import { SpawnResult } from './types';

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_OUTPUT_LIMIT_BYTES = 100 * 1024;

export interface RunShellProcessOptions {
  commandLine?: string;
  cwd: string;
  timeoutMs?: number;
  outputLimitBytes?: number;
  env?: Record<string, string>;
  spawnArgs?: string[];
  spawnBin?: string;
  shell?: boolean;
}

/**
 * Low-level primitive: spawn a process capturing bounded stdout/stderr and
 * exit code, enforcing timeout (with process-tree kill) and output limits.
 * Mirrors the guarantees of CommandPolicy; used by the PowerShell and CMD
 * executors.
 */
export function runShellProcess(opts: RunShellProcessOptions): Promise<SpawnResult> {
  const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const outputLimit = opts.outputLimitBytes ?? DEFAULT_OUTPUT_LIMIT_BYTES;

  return new Promise((resolve, reject) => {
    const start = Date.now();
    if (!opts.spawnBin && !opts.commandLine) {
      reject(new CommandError('COMMAND_SPAWN_FAILED', 'Either commandLine or spawnBin must be provided.'));
      return;
    }
    const child = opts.spawnBin
      ? spawn(opts.spawnBin, opts.spawnArgs ?? [], {
          cwd: opts.cwd,
          env: { ...process.env, ...opts.env },
          windowsHide: true,
        })
      : spawn(opts.commandLine as string, {
          cwd: opts.cwd,
          shell: opts.shell ?? true,
          env: { ...process.env, ...opts.env },
          windowsHide: true,
        });

    let stdout = '';
    let stderr = '';
    let truncated = false;
    let settled = false;

    const timer = setTimeout(() => {
      settled = true;
      killTree(child.pid);
      reject(new CommandError('COMMAND_TIMEOUT', `Command timed out after ${timeout}ms`));
    }, timeout);

    child.stdout?.on('data', (chunk: Buffer) => {
      const remaining = outputLimit - stdout.length;
      if (remaining > 0) {
        stdout += chunk.toString().slice(0, remaining);
        if (chunk.length > remaining) truncated = true;
      } else {
        truncated = true;
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const remaining = outputLimit - stderr.length;
      if (remaining > 0) {
        stderr += chunk.toString().slice(0, remaining);
        if (chunk.length > remaining) truncated = true;
      } else {
        truncated = true;
      }
    });

    child.on('close', (code) => {
      if (settled) return;
      clearTimeout(timer);
      resolve({
        stdout,
        stderr,
        exitCode: code,
        durationMs: Date.now() - start,
        truncated,
        timedOut: false,
      });
    });

    child.on('error', (err) => {
      if (settled) return;
      clearTimeout(timer);
      reject(new CommandError('COMMAND_SPAWN_FAILED', err.message));
    });
  });
}

export function killTree(pid: number | undefined) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  }
}