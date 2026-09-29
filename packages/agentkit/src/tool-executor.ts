import fs from 'fs/promises';
import path from 'path';
import { ToolRegistry } from '@by-ai-lab/tools';
import { AgentKitError, ArtifactRecord, FileBackup, PlanStep, StepResult } from './types';
import { ActionJournal, AgentToolRegistry } from './permissions';
import { ProcessRunner } from './process-runner';
import { WorkspaceGuard } from './workspace-guard';

/**
 * Sections 7, 10, 11 — Tool executor + filesystem layer.
 *
 * Every deterministic plan step is executed here after permission + approval
 * checks. Writes go through real file backups (FileBackup) so the recovery
 * engine can restore prior state; writes are atomic (tmp file + rename) so a
 * crash never leaves a half-written source file.
 */
export interface ExecutorOptions {
  workspaceRoot: string;
  userId: string;
  taskId: string;
  maxOutputBytes: number;
  signal: AbortSignal;
  requireApproval: (action: string, targets: string[], reason: string) => Promise<void>;
  onArtifact: (artifact: ArtifactRecord) => void;
  onBackup: (backup: FileBackup) => void;
}

export class ToolExecutor {
  constructor(
    private readonly registry: AgentToolRegistry,
    private readonly innerRegistry: ToolRegistry,
    private readonly guard: WorkspaceGuard,
    private readonly runner: ProcessRunner,
    private readonly journal: ActionJournal,
    private readonly opts: ExecutorOptions
  ) {}

  /** Dry-run one step: describe the effect without touching anything. */
  dryRunStep(step: PlanStep): { tool?: string; effect: string; mutating: boolean } {
    switch (step.kind) {
      case 'EDIT':
        return { tool: 'filesystem.write', effect: `write ${step.args?.path ?? '(file)'}`, mutating: true };
      case 'COMMAND':
        return { tool: 'command.run', effect: `run ${step.command ?? '(command)'}`, mutating: true };
      case 'VERIFY':
        return { tool: 'verify', effect: describeVerify(step), mutating: false };
      default:
        return {
          tool: step.tool,
          effect: step.tool ? `run tool ${step.tool}` : 'model reasoning',
          mutating: false,
        };
    }
  }

  /** Execute a deterministic step. Approval is awaited inside (paused run). */
  async executeStep(step: PlanStep): Promise<StepResult> {
    const started = Date.now();
    if (this.opts.signal.aborted) {
      return { stepId: step.id, title: step.title, status: 'CANCELLED', durationMs: 0, attempts: 0 };
    }

    // Tool-less INSPECT/ANALYZE steps need model reasoning. A deterministic
    // run has no model wired here, so the honest outcome is SKIPPED — never a
    // fabricated analysis (section 117: no fake implementations).
    if (!step.tool && (step.kind === 'INSPECT' || step.kind === 'ANALYZE')) {
      return {
        stepId: step.id,
        title: step.title,
        status: 'SKIPPED' as const,
        durationMs: Date.now() - started,
        attempts: 0,
        output: { note: 'requires model reasoning — skipped in deterministic run' },
      };
    }

    // Control-flow errors must surface to the runtime (approval rejection/
    // expiry, cancellation, policy blocks) — swallowing them into a FAILED
    // step would mask WHY the task stopped and trigger pointless retries.
    try {
      const output = await this.runStep(step);
      return { stepId: step.id, title: step.title, status: 'SUCCESS', output, durationMs: Date.now() - started, attempts: 1 };
    } catch (err) {
      if (err instanceof AgentKitError) {
        const control = ['CANCELLED', 'APPROVAL_REJECTED', 'APPROVAL_EXPIRED', 'BLOCKED_ACTION', 'PERMISSION_DENIED'];
        if (control.includes(err.code)) throw err;
      }
      const message =
        err instanceof AgentKitError
          ? `${err.code}: ${err.message}`
          : err instanceof Error
            ? err.message
            : String(err);
      const cancelled = err instanceof AgentKitError && err.code === 'CANCELLED';
      return {
        stepId: step.id,
        title: step.title,
        status: cancelled ? 'CANCELLED' : 'FAILED',
        error: message,
        durationMs: Date.now() - started,
        attempts: 1,
      };
    }
  }

  private async runStep(step: PlanStep): Promise<unknown> {
    switch (step.kind) {
      case 'EDIT':
        return this.writeFile(step);
      case 'COMMAND':
        return this.runCommand(step);
      case 'VERIFY':
        return this.runVerify(step);
      default:
        return this.runTool(step);
    }
  }

  // -- EDIT ---------------------------------------------------------------

  private async writeFile(step: PlanStep): Promise<unknown> {
    const rel = String(step.args?.path ?? '');
    const content = String(step.content ?? '');
    const abs = this.guard.resolve(rel);
    let previous: string | null = null;
    try {
      previous = await fs.readFile(abs, 'utf-8');
    } catch {
      previous = null;
    }

    await this.opts.requireApproval('filesystem.write', [abs], `Modify ${rel}${previous === null ? ' (new file)' : ''}`);

    // Real backup for the recovery engine.
    this.opts.onBackup({ path: abs, previousContent: previous, backedUpAt: new Date().toISOString() });

    await fs.mkdir(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.byai-tmp`;
    await fs.writeFile(tmp, content, 'utf-8');
    await fs.rename(tmp, abs);

    this.journal.append({
      taskId: this.opts.taskId,
      stepId: step.id,
      at: new Date().toISOString(),
      tool: 'filesystem.write',
      action: 'write',
      permission: 'APPROVAL_REQUIRED',
      target: abs,
      result: 'SUCCESS',
      durationMs: 0,
      reversible: true,
    });

    const artifact: ArtifactRecord = {
      path: abs,
      change: previous === null ? 'created' : 'modified',
      taskId: this.opts.taskId,
      stepId: step.id,
      at: new Date().toISOString(),
      undoable: true,
    };
    this.opts.onArtifact(artifact);
    return { success: true, created: previous === null, path: abs };
  }

  // -- COMMAND ------------------------------------------------------------

  private async runCommand(step: PlanStep): Promise<unknown> {
    const command = String(step.command ?? step.args?.command ?? '');
    this.guard.assertSafeCommand(command);
    this.runner.assertAllowed(command);
    await this.opts.requireApproval('command.run', [command], `Run command: ${command}`);
    this.journal.append({
      taskId: this.opts.taskId,
      stepId: step.id,
      at: new Date().toISOString(),
      tool: 'command.run',
      action: 'execute',
      permission: 'APPROVAL_REQUIRED',
      target: command,
      result: 'SUCCESS',
      durationMs: 0,
      reversible: false,
    });
    const res = await this.runner.run(command, this.opts.signal);
    return {
      exitCode: res.exitCode,
      stdout: res.stdout.slice(0, this.opts.maxOutputBytes),
      stderr: res.stderr.slice(0, 8192),
      durationMs: res.durationMs,
    };
  }

  // -- VERIFY -------------------------------------------------------------

  private async runVerify(step: PlanStep): Promise<unknown> {
    const checks = step.verify;
    if (!checks) {
      throw new AgentKitError('INVALID_INPUT', 'VERIFY step without expectations.');
    }
    if (checks.kind === 'fileExists') {
      const abs = this.guard.resolve(String(checks.path ?? ''));
      const stat = await fs.stat(abs).catch(() => null);
      return { exists: stat !== null, path: abs };
    }
    if (checks.kind === 'fileContains') {
      const abs = this.guard.resolve(String(checks.path ?? ''));
      const content = await fs.readFile(abs, 'utf-8').catch(() => '');
      return { contains: content.includes(String(checks.needle ?? '')), path: abs };
    }
    if (checks.kind === 'commandExitZero') {
      const command = String(checks.command ?? step.command ?? '');
      this.runner.assertAllowed(command);
      const res = await this.runner.run(command, this.opts.signal);
      return { exitCode: res.exitCode, ok: res.exitCode === 0, stdout: res.stdout.slice(-4000) };
    }
    throw new AgentKitError('INVALID_INPUT', 'Unknown verification kind.');
  }

  // -- generic tool -------------------------------------------------------

  private async runTool(step: PlanStep): Promise<unknown> {
    const toolId = String(step.tool ?? '');
    this.registry.assertRunnable(toolId);
    const permission = this.registry.permissionOf(toolId);

    if (permission === 'APPROVAL_REQUIRED') {
      await this.opts.requireApproval(toolId, [toolId], `Run tool ${toolId}`);
    }

    const validated = this.innerRegistry.validateInput(toolId, step.args ?? {});
    const result = await this.innerRegistry.execute(toolId, validated, {
      userId: this.opts.userId,
      sessionId: this.opts.taskId,
      workspace: this.opts.workspaceRoot,
      authorizedDirectories: [this.opts.workspaceRoot],
      authorizedEnvironments: [],
    });

    this.journal.append({
      taskId: this.opts.taskId,
      stepId: step.id,
      at: new Date().toISOString(),
      tool: toolId,
      action: 'execute',
      permission,
      result: 'SUCCESS',
      durationMs: 0,
      reversible: false,
    });
    return result;
  }
}

function describeVerify(step: PlanStep): string {
  if (step.verify?.kind === 'fileExists') return `check file exists: ${step.verify.path}`;
  if (step.verify?.kind === 'fileContains') return `check file contains "${(step.verify.needle ?? '').slice(0, 40)}"`;
  if (step.verify?.kind === 'commandExitZero') return `check command exits 0: ${step.verify.command ?? step.command ?? ''}`;
  return 'verification';
}
