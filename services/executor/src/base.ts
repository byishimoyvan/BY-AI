import { WorkspacePolicy } from '@by-ai-lab/security';
import {
  ShellExecutor,
  ShellExecutorOptions,
  ShellKind,
  ShellRequest,
  ShellResult,
} from './types';
import { runShellProcess } from './spawn';

export { runShellProcess };
export type { ShellExecutorOptions, ShellRequest, ShellResult, ShellKind } from './types';

/**
 * Common implementation for the controlled PowerShell / CMD executors.
 * Every execution is confined to the authorized root(s), time-boxed and
 * output-limited by runShellProcess, and redacted by WorkPolicy callers.
 */
export abstract class BaseShellExecutor implements ShellExecutor {
  abstract readonly kind: ShellKind;

  constructor(protected readonly opts: ShellExecutorOptions) {}

  private assertCwd(cwd: string): string {
    const policy = new WorkspacePolicy(this.opts.authorizedRoots[0] ?? process.cwd());
    return policy.assertAuthorized(cwd, this.opts.authorizedRoots);
  }

  protected abstract buildCommandLine(command: string): { bin: string; args: string[] };

  async execute(request: ShellRequest): Promise<ShellResult> {
    const cwd = this.assertCwd(request.cwd);
    const { bin, args } = this.buildCommandLine(request.command);
    const result = await runShellProcess({
      spawnBin: bin,
      spawnArgs: args,
      cwd,
      timeoutMs: request.timeoutMs ?? this.opts.timeoutMs,
      outputLimitBytes: this.opts.outputLimitBytes,
    });
    return { ...result, shell: this.kind, command: request.command, cwd };
  }
}