import { spawn } from 'child_process';
import { AgentKitError } from './types';

/**
 * Section 9 — Safe process runner.
 *
 * Fixed allowlist of development commands (npm test/build/lint/typecheck,
 * node, git status/diff/log). The command string is parsed into argv and
 * matched against the allowlist — no shell, no concatenation, no injection.
 * Cancellation kills the child process tree; output is size-capped.
 */
const ALLOWED_PREFIXES: Array<{ argv: string[] }> = [
  { argv: ['npm', 'test'] },
  { argv: ['npm', 'run', 'test'] },
  { argv: ['npm', 'run', 'build'] },
  { argv: ['npm', 'run', 'lint'] },
  { argv: ['npm', 'run', 'typecheck'] },
  { argv: ['npx', 'tsc'] },
  { argv: ['npx', 'vitest', 'run'] },
  { argv: ['node'] },
  { argv: ['git', 'status'] },
  { argv: ['git', 'diff'] },
  { argv: ['git', 'log'] },
];

export interface ProcessRunResult {
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  cancelled: boolean;
}

export class ProcessRunner {
  constructor(
    private readonly workspaceRoot: string,
    private readonly opts: { timeoutMs?: number; maxOutputBytes?: number } = {}
  ) {}

  /**
   * Validate an arbitrary command string without running it (dry-run + planner use).
   */
  assertAllowed(command: string): string[] {
    const argv = command.trim().split(/\s+/).filter(Boolean);
    if (argv.length === 0) {
      throw new AgentKitError('INVALID_INPUT', 'Empty command.');
    }
    const base = argv[0].toLowerCase();
    const second = (argv[1] ?? '').toLowerCase();
    const third = (argv[2] ?? '').toLowerCase();

    const ok = ALLOWED_PREFIXES.some((p) => {
      const a = p.argv.map((x) => x.toLowerCase());
      if (a.length === 1) return base === a[0];
      if (a.length === 2) return base === a[0] && second === a[1];
      return base === a[0] && second === a[1] && (a[2] === undefined || third === a[2]);
    });
    if (!ok) {
      throw new AgentKitError('COMMAND_BLOCKED', `Command is not on the allowlist: ${argv.slice(0, 3).join(' ')}`);
    }
    return argv;
  }

  /** Run an allowlisted command with timeout + cancellation. */
  run(command: string, signal?: AbortSignal, cwd?: string): Promise<ProcessRunResult> {
    let argv = this.assertAllowed(command);
    const timeoutMs = this.opts.timeoutMs ?? 120_000;
    const maxOut = this.opts.maxOutputBytes ?? 512 * 1024;
    const started = Date.now();

    // On Windows npm/npx are .cmd files that Node refuses to spawn without a
    // shell. Route ONLY those fixed allowlisted invocations through cmd.exe
    // (their arguments are fixed strings from the allowlist — no user text),
    // everything else (node, git) spawns directly without any shell.
    const base = argv[0].toLowerCase();
    const needsCmd = process.platform === 'win32' && (base === 'npm' || base === 'npx');
    if (needsCmd) {
      for (const a of argv.slice(1)) {
        if (/[^A-Za-z0-9:@\/._-]/.test(a)) {
          throw new AgentKitError('COMMAND_BLOCKED', 'npm/npx arguments must be plain tokens on this platform.');
        }
      }
      argv = ['cmd.exe', '/d', '/s', '/c', ...argv];
    }

    return new Promise<ProcessRunResult>((resolve, reject) => {
      const child = spawn(argv[0], argv.slice(1), {
        cwd: cwd ?? this.workspaceRoot,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      let capped = false;
      let timedOut = false;
      let cancelled = false;
      let settled = false;

      const onData = (chunk: Buffer) => {
        if (stdout.length + stderr.length > maxOut) {
          capped = true;
          child.kill();
          return;
        }
        stdout += chunk.toString('utf-8');
      };
      const onErr = (chunk: Buffer) => {
        if (stdout.length + stderr.length > maxOut) return;
        stderr += chunk.toString('utf-8');
      };
      child.stdout?.on('data', onData);
      child.stderr?.on('data', onErr);

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, timeoutMs);

      const onAbort = () => {
        cancelled = true;
        child.kill();
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const finish = (exitCode: number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (cancelled) {
          reject(new AgentKitError('CANCELLED', 'Process cancelled.', true));
          return;
        }
        if (timedOut) {
          reject(new AgentKitError('TIMEOUT', `Command timed out after ${timeoutMs}ms: ${command}`, true));
          return;
        }
        const note = capped ? '\n[output truncated]' : '';
        resolve({
          command,
          exitCode,
          stdout: stdout + (capped ? note : ''),
          stderr: capped ? stderr + note : stderr,
          durationMs: Date.now() - started,
          timedOut,
          cancelled,
        });
      };

      child.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new AgentKitError('PROCESS_FAILED', `Failed to start command: ${err.message}`));
        }
      });
      child.on('close', (code) => finish(code));
    });
  }
}
