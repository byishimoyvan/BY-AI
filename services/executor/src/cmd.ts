import { BaseShellExecutor } from './base';
import { ShellExecutorOptions } from './types';

/**
 * Controlled Windows CMD executor.
 * Runs commands through cmd.exe (/d /s /c) inside an authorized workspace
 * directory, with timeout and output limits enforced.
 */
export class WindowsShellExecutor extends BaseShellExecutor {
  readonly kind = 'cmd' as const;

  constructor(opts: ShellExecutorOptions) {
    super(opts);
  }

  protected buildCommandLine(command: string): { bin: string; args: string[] } {
    return { bin: 'cmd.exe', args: ['/d', '/s', '/c', command] };
  }
}

export { BaseShellExecutor };