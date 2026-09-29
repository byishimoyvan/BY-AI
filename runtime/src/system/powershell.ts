import { ShellExecutor } from '@by-ai-lab/executor';

export interface RunOutcome {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

/**
 * Read-oriented PowerShell wrapper. Every query is a controlled, time-boxed
 * command through the shared executor used by the rest of the runtime. Nothing
 * here mutates the machine; control actions live in the dedicated services and
 * are gated by the risk/approval layer before they are ever invoked.
 */
export class PowerShellService {
  constructor(
    private executor: ShellExecutor,
    private workspaceRoot: string,
    private defaultTimeoutMs = 15_000
  ) {}

  async run(command: string, timeoutMs?: number): Promise<RunOutcome> {
    try {
      const result = await this.executor.execute({
        command,
        cwd: this.workspaceRoot,
        timeoutMs: timeoutMs ?? this.defaultTimeoutMs,
      });
      return { ok: result.exitCode === 0, stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode };
    } catch (err) {
      return {
        ok: false,
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
        exitCode: null,
      };
    }
  }

  /**
   * Run a CSV-producing query and return the data rows (header dropped) as
   * columns.
   */
  async rows(command: string, timeoutMs?: number): Promise<string[][]> {
    const out = await this.run(command, timeoutMs);
    if (!out.ok) return [];
    return parseCsv(out.stdout);
  }

  /**
   * Run a "col1|col2|..."-producing query and return the split columns of the
   * first meaningful line, or null when the query failed.
   */
  async fields(command: string, separator = '|', timeoutMs?: number): Promise<string[] | null> {
    const out = await this.run(command, timeoutMs);
    const first = firstLine(out.stdout);
    if (!out.ok || !first) return null;
    return first.split(separator).map((s) => s.trim());
  }
}

export function parseCsv(value: string): string[][] {
  return value
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(1)
    .map((l) => l.split(',').map((cell) => cell.replace(/^"|"$/g, '').replace(/""/g, '"')))
    .filter((cols) => cols.length > 0);
}

export function firstLine(value: string): string | null {
  const line = value
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  return line ?? null;
}

/** Convert a possibly-empty string into an undefined-safe number. */
export function num(value: string | undefined): number | undefined {
  if (value === undefined || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}