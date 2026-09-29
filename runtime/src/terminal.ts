import { WorkspacePolicy, classifyCommand, CommandCategory } from '@by-ai-lab/security';
import {
  ShellExecutor,
  ShellKind,
  ShellResult,
} from '@by-ai-lab/executor';
import { ApprovalRecord, ApprovalServiceLike } from '@by-ai-lab/security';
import { RuntimeLogger } from './logging';

export type TerminalDecision = 'APPROVED' | 'REJECTED' | 'EXPIRED';

export interface TerminalRequest {
  command: string;
  cwd: string;
  reason?: string;
  timeoutMs?: number;
}

export interface TerminalResult extends ShellResult {
  category: CommandCategory;
  approved: boolean;
  approvalId?: string;
  warn?: boolean;
}

export class TerminalCommandError extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message);
    this.name = 'TerminalCommandError';
  }
}

export interface ControlledTerminalOptions {
  executor: ShellExecutor;
  approval: ApprovalServiceLike;
  userId: string;
  workspaceRoot: string;
  logger: RuntimeLogger;
  policy?: {
    autoApproveSafe?: boolean;
    blockUnknown?: boolean;
  };
}

const APPROVAL_POLL_MS = 500;
const APPROVAL_DEFAULT_TTL_MS = 5 * 60 * 1000;

/**
 * BY AI controlled terminal.
 *
 * USER TERMINAL: the user types a command.
 * AGENT TERMINAL: BY AI proposes a command.
 *
 * Either way the command is classified with CommandPolicy, confined to the
 * authorized workspace, executed through the controlled shell executor, and
 * non-safe commands require approval via the SAME ApprovalService used
 * everywhere else in the platform. Every execution is redacted and logged.
 */
export class ControlledTerminal {
  readonly kind: ShellKind;

  constructor(private opts: ControlledTerminalOptions) {
    this.kind = opts.executor.kind;
  }

  async execute(
    request: TerminalRequest,
    decide?: (approval: ApprovalRecord) => Promise<TerminalDecision>
  ): Promise<TerminalResult> {
    const { command, cwd } = request;

    new WorkspacePolicy(this.opts.workspaceRoot).assertAuthorized(cwd, [this.opts.workspaceRoot]);

    const { category, reason } = classifyCommand(command, this.opts.executor.kind);

    if (category === 'BLOCKED') {
      this.opts.logger.security(`TERMINAL BLOCKED command: ${redactCommand(command)}`);
      throw new TerminalCommandError(
        'COMMAND_BLOCKED',
        reason ?? 'Command is blocked by CommandPolicy.'
      );
    }

    if (category === 'SAFE' && this.opts.policy?.autoApproveSafe !== false) {
      const result = await this.run(request);
      return { ...result, category, approved: true };
    }

    // APPROVAL_REQUIRED or DANGEROUS (or SAFE but confirmation forced)
    const approval = await this.opts.approval.create({
      userId: this.opts.userId,
      toolId: 'terminal.execute',
      risk: 'APPROVAL_REQUIRED',
      reason: request.reason ?? `BY AI wants to run a terminal command: ${redactCommand(command).slice(0, 160)}`,
      input: { command: redactCommand(command), cwd },
      ttlMs: APPROVAL_DEFAULT_TTL_MS,
    });

    this.opts.logger.agent('TERMINAL approval requested', {
      approvalId: approval.id,
      command: redactCommand(command),
    });

    let decision: TerminalDecision;
    if (decide) {
      decision = await decide(approval);
    } else {
      decision = await this.waitForDecision(approval.id);
    }

    if (decision === 'APPROVED') {
      await this.opts.approval.approve(approval.id, this.opts.userId).catch(() => undefined);
    } else {
      await this.opts.approval.reject(approval.id, this.opts.userId).catch(() => undefined);
    }

    if (decision !== 'APPROVED') {
      const record = await this.opts.approval.getOrThrow(approval.id).catch(() => approval);
      this.opts.logger.security('TERMINAL command rejected', {
        approvalId: approval.id,
        command: redactCommand(command),
      });
      return {
        shell: this.kind,
        command,
        cwd,
        stdout: '',
        stderr: `Command rejected (${record.status}).`,
        exitCode: 0,
        durationMs: 0,
        truncated: false,
        timedOut: false,
        category,
        approved: false,
        approvalId: approval.id,
        warn: category === 'DANGEROUS',
      };
    }

    const result = await this.run(request);
    return {
      ...result,
      category,
      approved: true,
      approvalId: approval.id,
      warn: category === 'DANGEROUS',
    };
  }

  private async run(request: TerminalRequest): Promise<ShellResult> {
    try {
      const result = await this.opts.executor.execute({
        command: request.command,
        cwd: request.cwd,
        timeoutMs: request.timeoutMs,
      });
      this.opts.logger.runtime('TERMINAL executed', {
        command: redactCommand(request.command),
        exitCode: result.exitCode,
        durationMs: result.durationMs,
      });
      return result;
    } catch (err) {
      this.opts.logger.warn('runtime', 'TERMINAL failed', {
        command: redactCommand(request.command),
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  private async waitForDecision(approvalId: string): Promise<TerminalDecision> {
    const start = Date.now();
    while (Date.now() - start < APPROVAL_DEFAULT_TTL_MS) {
      await sleep(APPROVAL_POLL_MS);
      let record;
      try {
        record = await this.opts.approval.getOrThrow(approvalId);
      } catch {
        return 'REJECTED';
      }
      if (record.status === 'APPROVED') return 'APPROVED';
      if (record.status === 'REJECTED') return 'REJECTED';
      if (record.status === 'EXPIRED') return 'EXPIRED';
      if (record.status === 'CANCELLED') return 'REJECTED';
    }
    return 'EXPIRED';
  }
}

function redactCommand(command: string): string {
  // hide inline credentials like --token=abc / password:xyz / ?key=
  return command
    .replace(/--(?:token|key|password|secret|auth)=[^\s]+/gi, '--$1=[REDACTED]')
    .replace(/(password|passwd|secret|token)([:=]\s*)[^\s]+/gi, '$1$2[REDACTED]');
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export type { ShellResult } from '@by-ai-lab/executor';