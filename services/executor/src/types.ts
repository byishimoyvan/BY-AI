export type ShellKind = 'powershell' | 'cmd';

export interface ShellExecutorOptions {
  authorizedRoots: string[];
  timeoutMs?: number;
  outputLimitBytes?: number;
}

export interface ShellRequest {
  command: string;
  cwd: string;
  timeoutMs?: number;
}

export interface ShellResult {
  shell: ShellKind;
  command: string;
  cwd: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  truncated: boolean;
  timedOut: boolean;
}

export interface SpawnResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  truncated: boolean;
  timedOut: boolean;
}

export interface ShellExecutor {
  readonly kind: ShellKind;
  execute(request: ShellRequest): Promise<ShellResult>;
}