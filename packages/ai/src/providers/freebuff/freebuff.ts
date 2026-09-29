import { runProcessOnce } from '../../process';

export interface FreebuffInfo {
  installed: boolean;
  path?: string;
  version?: string;
  /** Freebuff is a TTY chat client; auth state can only be determined by an interactive session. */
  authState: 'unknown' | 'requires_interactive_login';
  detail: string;
}

export const FREEBUFF_BINARY = 'freebuff';

/**
 * Detects the real Freebuff installation WITHOUT pretending. This never fakes
 * availability: it runs `freebuff --version` and reports a honest result.
 * Freebuff is a TTY-first chat assistant — if it is installed but not logged in
 * (`freebuff login`), the only usable integration surface is interactive.
 */
export async function detectFreebuff(options?: { env?: Record<string, string | undefined> }): Promise<FreebuffInfo> {
  const res = await runProcessOnce(FREEBUFF_BINARY, {
    args: ['--version'],
    timeoutMs: 15_000,
    shell: true,
    env: options?.env,
  });

  if (res.code !== 0 && !/error:\s/i.test(res.stdout) && !res.stdout.trim()) {
    return {
      installed: false,
      authState: 'requires_interactive_login',
      detail: `Freebuff not found on PATH (stdio wrapped by: ${FREEBUFF_BINARY}). Install it with: npm install -g freebuff`,
    };
  }

  const combined = `${res.stdout}\n${res.stderr}`.replace(/\x1B\[[0-9;]*[A-Za-z]/g, '').trim();
  const version = combined.match(/(\d+\.\d+\.\d+)/)?.[1] ?? undefined;

  return {
    installed: true,
    version,
    authState: 'requires_interactive_login',
    detail: `Freebuff ${version ?? 'v?'} detected. NOTE: Freebuff is a TTY chat assistant; it needs an interactive session (freebuff login) and cannot be called headlessly through a stable API today.`,
  };
}

/**
 * Invokes the real freebuff executable with a single prompt. Freebuff's current
 * stable interface is an interactive chat TUI, so this is best-effort: it sends
 * the prompt on stdin, captures output for a bounded time, strips control codes,
 * and reports exactly what Freebuff printed — including its login/not-installed
 * errors. Never fabricates a response.
 */
export async function runFreebuffOnce(prompt: string, options: { cwd: string; timeoutMs?: number }): Promise<{
  ok: boolean;
  output: string;
  error?: string;
}> {
  const cwd = options.cwd;
  const res = await runProcessOnce(FREEBUFF_BINARY, {
    args: ['--cwd', cwd, '--trust-agents'],
    input: `${prompt}\n`,
    timeoutMs: options.timeoutMs ?? 60_000,
    shell: true,
    cwd,
  });

  const strip = (s: string) =>
    s
      .replace(/\x1B\[[0-9;]*[A-Za-z]/g, '')
      .replace(/\x1B\][^\u0007]*(\u0007|\u001b\\)/g, '')
      .replace(/[^\u0000-\uFFFF]/g, '');
  const combined = `${strip(res.stdout)}\n${strip(res.stderr)}`
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .join('\n');

  if (res.timedOut) {
    return { ok: false, output: combined, error: `Freebuff did not respond within ${options.timeoutMs ?? 60_000}ms (interactive TUI). Use interactive mode: freebuff` };
  }
  if (/not authenticated|login/i.test(combined)) {
    return { ok: false, output: combined, error: 'Freebuff is not authenticated. Run `freebuff login` interactively, then retry.' };
  }
  if (res.code !== 0 && !combined) {
    return { ok: false, output: combined, error: `Freebuff exited with code ${res.code}.` };
  }
  if (!combined) {
    return { ok: false, output: combined, error: 'Freebuff produced no output (unsupported headless invocation).' };
  }
  return { ok: true, output: combined };
}