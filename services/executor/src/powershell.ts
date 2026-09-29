import { execFile } from 'child_process';
import { BaseShellExecutor } from './base';
import { ShellExecutorOptions } from './types';

/**
 * Controlled PowerShell executor.
 *
 * Runs commands through powershell.exe (-NoLogo -NoProfile -NonInteractive)
 * inside an authorized workspace directory, with timeout and output limits
 * enforced by the underlying process primitive.
 */
export class PowerShellExecutor extends BaseShellExecutor {
  readonly kind = 'powershell' as const;

  constructor(
    opts: ShellExecutorOptions,
    private readonly launcher: string = 'powershell.exe'
  ) {
    super(opts);
  }

  protected buildCommandLine(command: string): { bin: string; args: string[] } {
    return {
      bin: this.launcher,
      args: [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        command,
      ],
    };
  }
}

/** Detect the available PowerShell binary: prefer full Windows PowerShell, then pwsh. */
export async function detectPowerShell(): Promise<string | null> {
  const candidates = ['powershell.exe', 'pwsh.exe'];
  for (const candidate of candidates) {
    const found = await new Promise<boolean>((resolve) => {
      execFile(
        candidate,
        ['-NoProfile', '-Command', 'Write-Output OK'],
        { timeout: 10_000, windowsHide: true },
        (err, stdout) => resolve(!err && String(stdout).includes('OK'))
      );
    });
    if (found) return candidate;
  }
  return null;
}

export { BaseShellExecutor };