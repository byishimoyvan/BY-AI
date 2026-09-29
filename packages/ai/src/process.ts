import { spawn } from 'child_process';

/**
 * Runs a short-lived external command once, feeding `input` to stdin and
 * capturing stdout/stderr. Bounded by `timeoutMs` — never hangs the runtime.
 */
export interface RunProcessOptions {
  input?: string;
  timeoutMs?: number;
  cwd?: string;
  shell?: boolean;
  /** Extra args to append (used by both real invocation and test stubs). */
  args?: string[];
  /** Child process environment (defaults to process.env). */
  env?: Record<string, string | undefined>;
}

export interface RunProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export function runProcessOnce(
  command: string,
  options: RunProcessOptions = {}
): Promise<RunProcessResult> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  return new Promise((resolve) => {
    // With shell:true we build the full line ourselves (quoting each arg) so
    // Node's deprecated arg-concatenation is never used and paths containing
    // spaces survive. Without shell, args are passed as an argv array.
    const shellLine =
      options.shell && options.args?.length
        ? `${command} ${options.args.map(shellQuote).join(' ')}`
        : command;
    const child = spawn(shellLine, options.shell ? [] : (options.args ?? []), {
      cwd: options.cwd,
      shell: options.shell,
      windowsHide: true,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let done = false;

    const finish = (code: number | null, timedOut: boolean) => {
      if (done) return;
      done = true;
      resolve({ code, stdout, stderr, timedOut });
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      finish(null, true);
    }, timeoutMs);

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (err) => {
      stderr += err.message;
      clearTimeout(timer);
      finish(null, false);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish(code, false);
    });

    if (options.input !== undefined) {
      child.stdin?.write(options.input);
    }
    child.stdin?.end();
  });
}

/** Safe quoting for the Windows/cmd shell line assembled in runProcessOnce. */
function shellQuote(arg: string): string {
  if (!/[\s"^]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '^"')}"`;
}