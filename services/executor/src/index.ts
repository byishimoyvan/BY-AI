import { PowerShellExecutor, detectPowerShell } from './powershell';
import { WindowsShellExecutor } from './cmd';
import { ShellExecutor, ShellExecutorOptions, ShellKind } from './types';
import { execFile } from 'child_process';

export function createShellExecutor(kind: ShellKind, opts: ShellExecutorOptions): ShellExecutor {
  switch (kind) {
    case 'powershell':
      return new PowerShellExecutor(opts);
    case 'cmd':
      return new WindowsShellExecutor(opts);
    default:
      throw new Error(`Unsupported shell kind: ${String(kind)}`);
  }
}

export async function defaultShellKind(): Promise<ShellKind> {
  const ps = await detectPowerShell();
  if (ps) return 'powershell';
  return 'cmd';
}

export function detectCmd(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('cmd.exe', ['/d', '/c', 'ver'], { timeout: 10_000, windowsHide: true }, (err) => {
      resolve(!err);
    });
  });
}

export type { ShellExecutor, ShellExecutorOptions, ShellKind, ShellResult, ShellRequest } from './types';
export { PowerShellExecutor, WindowsShellExecutor, detectPowerShell }; 
export { runShellProcess, killTree } from './spawn';
export * from './types';