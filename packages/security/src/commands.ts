import { spawn } from 'child_process';

export interface CommandLaunchResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
}

export class CommandPolicy {
  constructor(
    private opts: {
      authorizedRoots: string[];
      timeoutMs?: number;
      outputLimitBytes?: number;
      shell?: boolean;
    }
  ) {}

  get timeoutMs() {
    return this.opts.timeoutMs ?? 30_000;
  }

  get outputLimitBytes() {
    return this.opts.outputLimitBytes ?? 100 * 1024;
  }

  execute(command: string, cwd: string, env: Record<string, string> = {}): Promise<CommandLaunchResult> {
    if (!cwd) throw new CommandError('COMMAND_CWD_REQUIRED', 'A working directory is required.');
    // (cwd validation is performed by the caller via WorkspacePolicy.)

    const timeout = this.timeoutMs;
    const outputLimit = this.outputLimitBytes;

    return new Promise((resolve, reject) => {
      const start = Date.now();
      const child = spawn(command, {
        cwd,
        shell: this.opts.shell ?? true,
        env: {
          ...process.env,
          ...env,
        },
      });

      let stdout = '';
      let stderr = '';
      let settled = false;

      const timer = setTimeout(() => {
        settled = true;
        killTree(child.pid);
        reject(new CommandError('COMMAND_TIMEOUT', `Command timed out after ${timeout}ms`));
      }, timeout);

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdout.length < outputLimit) stdout += chunk.toString();
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < outputLimit) stderr += chunk.toString();
      });

      child.on('close', (code, _signal) => {
        if (settled) return;
        clearTimeout(timer);
        resolve({
          stdout,
          stderr,
          exitCode: code,
          durationMs: Date.now() - start,
        });
      });

      child.on('error', (err) => {
        if (settled) return;
        clearTimeout(timer);
        reject(new CommandError('COMMAND_SPAWN_FAILED', err.message));
      });
    });
  }
}

export class CommandError extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message);
    this.name = 'CommandError';
  }
}

export type ShellKind = 'powershell' | 'cmd';

export type CommandCategory = 'SAFE' | 'APPROVAL_REQUIRED' | 'DANGEROUS' | 'BLOCKED';

const SAFE_COMMAND_PATTERNS: RegExp[] = [
  /^\s*(pwd|Get-Location)$/i,
  /^\s*(dir|ls|Get-ChildItem)(\s+|$)/i,
  /^\s*(echo|Write-Host|Write-Output|Write-Verbose|Write-Debug)\s+/i,
  /^\s*whoami\b/i,
  /^\s*hostname\s*$/i,
  /^\s*Get-Date\b/i,
  /^\s*Get-Process\s*$/i,
  /^\s*(netstat|Get-NetTCPConnection|Get-NetUDPEndpoint)(\s+|$)/i,
  /^\s*Get-Service\s*$/i,
  /^\s*Get-NetFirewallProfile\b/i,
  /^\s*git\s+(status|diff|log|branch|show|rev-parse|remote(\s+-v)?)\b/i,
  /^\s*Test-Path\s+/i,
  /^\s*Get-Content\s+/i,
  /^\s*type\s+/i,
  /^\s*Get-CimInstance\s+/i,
  /^\s*Get-\w+\s*$/i,
];

const BLOCKED_COMMAND_PATTERNS: RegExp[] = [
  /netfirewallrule/i,
  /set-exclusion/i,
  /set-mppreference/i,
  /remove-mppreference/i,
  /disable.*defender/i,
  /mimikatz|dumpcred|credential_dump/i,
  /format(\s+|:)/i,
  /\bnet\s+user\b/i,
  /\bnet\s+localgroup\b/i,
  /new-localuser|remove-localuser|set-localuser|enable-localuser|disable-localuser/i,
  /(stop|remove|delete|set)-service\b/i,
  /remove-item\s+-recurse/i,
  /rmdir\s+\/s/i,
  /rd\s+\/s/i,
  /del\s+\/f\s+\/s/i,
  /drop\s+database/i,
  /drop\s+table/i,
  /format-volume/i,
  /remove-item\s+.*\\\\(system32|windows)\b/i,
  /del\s+.*:\\\\(windows|system32)\b/i,
  /reg\s+add\s+.*run\b/i,
  /disable-computerrestore/i,
  /set-unifiedgroup/i,
  /clear-eventlog/i,
];

const DANGEROUS_COMMAND_PATTERNS: RegExp[] = [
  /remove-item\b/i,
  /clear-content\b/i,
  /taskkill\b/i,
  /stop-process\b/i,
  /restart-computer|stop-computer|shutdown\b/i,
  /npm\s+audit\s+fix/i,
  /git\s+(reset\s+--hard|clean\s+-\w*f|push\s+--force)/i,
  /del\s+\/q/i,
  /rd\s+\/q/i,
  /empty-recyclebin|clear-recyclebin/i,
  /grant\s+.*:\/f/i,
  /takeown\b/i,
  /icacls\s+.*\/grant/i,
  /sqlcmd\s+-Q\s+.*(drop|truncate)/i,
  /mongosh\s+.*dropDatabase/i,
];

/**
 * Classify a command against the BY AI policy before execution.
 *
 * - SAFE: read-only inspection commands; may run directly.
 * - APPROVAL_REQUIRED: most mutating commands; needs explicit user approval.
 * - DANGEROUS: commands that can damage files, processes or system state;
 *   approval is mandatory and the caller should display a stronger warning.
 * - BLOCKED: commands that modify security controls, users, services, firewalls,
 *   or that perform destructive filesystem/database operations; the caller must
 *   not execute them through the normal approval path.
 *
 * Unknown commands default to APPROVAL_REQUIRED so nothing is silently allowed.
 */
export function classifyCommand(command: string, _shell: ShellKind = 'powershell'): {
  category: CommandCategory;
  reason?: string;
} {
  const text = command.trim();
  if (!text) return { category: 'APPROVAL_REQUIRED', reason: 'Empty command.' };

  if (BLOCKED_COMMAND_PATTERNS.some((re) => re.test(text))) {
    return {
      category: 'BLOCKED',
      reason: 'Command modifies security controls, accounts, services, firewall rules, or performs a destructive system/filesystem/database operation.',
    };
  }

  if (SAFE_COMMAND_PATTERNS.some((re) => re.test(text))) {
    return { category: 'SAFE' };
  }

  if (DANGEROUS_COMMAND_PATTERNS.some((re) => re.test(text))) {
    return {
      category: 'DANGEROUS',
      reason: 'Command can terminate processes, delete files, change git history, or alter system state.',
    };
  }

  return { category: 'APPROVAL_REQUIRED' };
}

/** Kill a process and its children (tree). On Windows uses taskkill /T /F. */
function killTree(pid: number | undefined) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      process.kill(pid, 'SIGKILL');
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