import { randomUUID } from 'crypto';
import { ApprovalServiceLike, PermissionService } from '@by-ai-lab/security';
import { ToolRegistry } from '@by-ai-lab/tools';
import {
  AgentKitError,
  AgentTaskEvent,
  AgentTaskResult,
  ArtifactRecord,
  DEFAULT_TASK_LIMITS,
  DryRunReport,
  FileBackup,
  StepResult,
  TaskEventListener,
  TaskLimits,
  TaskPlan,
  TaskState,
  VerificationReport,
} from './types';
import { ActionJournal, AgentToolRegistry } from './permissions';
import { WorkspaceGuard } from './workspace-guard';
import { ProcessRunner } from './process-runner';
import { ToolExecutor } from './tool-executor';
import { ArtifactManager, RecoveryEngine } from './artifacts';
import { ApprovalManager } from './approval-manager';
import { TaskPlanner, TaskGraph } from './planner';
import { VerificationEngine } from './verification';

/**
 * Sections 16–17, 21 — Agent runtime.
 *
 * Owns the full task lifecycle:
 *   CREATED → PLANNING → EXECUTING → (WAITING_APPROVAL) → VERIFYING →
 *   COMPLETED | PARTIAL | FAILED | CANCELLED | TIMEOUT | BLOCKED
 *
 * The planner produces deterministic steps; mutating steps pause for approval
 * (via the existing packages/security ApprovalServiceLike); verification runs
 * from the plan's VERIFY steps and an unverified mutating task is reported
 * PARTIAL/UNVERIFIED — never a false success.
 */
export interface AgentRuntimeOptions {
  workspaceRoot: string;
  registry: ToolRegistry;
  approval: ApprovalServiceLike;
  userId: string;
  limits?: Partial<TaskLimits>;
  extraAuthorizedRoots?: string[];
  processTimeoutMs?: number;
  approvalTtlMs?: number;
}

export class AgentRuntime {
  private readonly limits: TaskLimits;
  private readonly toolRegistry: AgentToolRegistry;
  private readonly guard: WorkspaceGuard;
  private readonly runner: ProcessRunner;
  private readonly planner: TaskPlanner;
  private readonly verifier: VerificationEngine;
  private readonly listeners: TaskEventListener[] = [];
  private readonly controllers = new Map<string, AbortController>();
  private readonly states = new Map<string, TaskState>();
  private readonly recoveries = new Map<string, RecoveryEngine>();
  private readonly history: Array<{
    taskId: string;
    goal: string;
    status: AgentTaskResult['status'];
    durationMs: number;
    at: string;
  }> = [];

  constructor(private readonly opts: AgentRuntimeOptions) {
    this.limits = { ...DEFAULT_TASK_LIMITS, ...opts.limits };
    const permission = new PermissionService();
    this.toolRegistry = new AgentToolRegistry(opts.registry, (id) => permission.riskLevel(id));
    this.guard = new WorkspaceGuard({
      workspaceRoot: opts.workspaceRoot,
      extraAuthorizedRoots: opts.extraAuthorizedRoots,
    });
    this.runner = new ProcessRunner(opts.workspaceRoot, {
      timeoutMs: opts.processTimeoutMs ?? 120_000,
      maxOutputBytes: this.limits.maxOutputBytes,
    });
    this.planner = new TaskPlanner({ workspaceRoot: opts.workspaceRoot });
    this.verifier = new VerificationEngine(this.guard, this.runner);
  }

  on(listener: TaskEventListener): () => void {
    this.listeners.push(listener);
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  private async emit(event: AgentTaskEvent): Promise<void> {
    for (const l of this.listeners) {
      await l(event);
    }
  }

  // -- introspection API (section 121) ------------------------------------

  getAvailableTools() {
    return this.toolRegistry.list();
  }

  getTaskState(taskId: string): TaskState | undefined {
    return this.states.get(taskId);
  }

  getTaskHistory() {
    return [...this.history];
  }

  /** Section 20 — dry run: what WOULD happen, without touching anything. */
  dryRun(request: string): DryRunReport {
    const taskId = randomUUID();
    const plan = this.planner.buildPlan(taskId, request);
    const approvalsNeeded: Array<{ action: string; targets: string[] }> = [];
    for (const step of plan.steps) {
      if (step.kind === 'EDIT') {
        approvalsNeeded.push({ action: 'filesystem.write', targets: [String(step.args?.path ?? '')] });
      }
      if (step.kind === 'COMMAND') {
        approvalsNeeded.push({ action: 'command.run', targets: [String(step.command ?? '')] });
      }
    }
    return {
      goal: plan.goal,
      steps: plan.steps.map((s) => ({
        id: s.id,
        title: s.title,
        tool: s.tool ?? (s.kind === 'COMMAND' ? 'command.run' : s.kind === 'EDIT' ? 'filesystem.write' : undefined),
        kind: s.kind,
        mutating: s.kind === 'EDIT' || s.kind === 'COMMAND',
      })),
      mutating: plan.mutating,
      approvalsNeeded,
      note: plan.mutating
        ? 'Dry run only: nothing was modified. The real run asks for approval before each mutating step.'
        : 'Dry run only: this plan performs no modifications.',
    };
  }

  /** Execute an explicit plan end-to-end (used when the caller builds the plan). */
  async executePlan(plan: TaskPlan, opts: { signal?: AbortSignal } = {}): Promise<AgentTaskResult> {
    return this.executeTask(plan.goal, { ...opts, planOverride: plan });
  }

  /** Execute a natural-language task end-to-end. */
  async executeTask(request: string, opts: { dryRun?: boolean; signal?: AbortSignal; planOverride?: TaskPlan } = {}): Promise<AgentTaskResult> {
    const taskId = randomUUID();
    const controller = new AbortController();
    this.controllers.set(taskId, controller);
    const onExternalAbort = () => controller.abort();
    opts.signal?.addEventListener('abort', onExternalAbort, { once: true });

    const started = Date.now();
    const journal = new ActionJournal(this.opts.workspaceRoot, taskId);
    const artifacts = new ArtifactManager();
    const recovery = new RecoveryEngine();
    this.recoveries.set(taskId, recovery);
    const approvals = new ApprovalManager(this.opts.approval, this.opts.userId, this.opts.approvalTtlMs ?? 10 * 60 * 1000);
    const warnings: string[] = [];
    const errors: string[] = [];

    let plan: TaskPlan | null = null;
    let stepResults: StepResult[] = [];
    let verification: VerificationReport = { verdict: 'UNVERIFIED', checks: [], at: new Date().toISOString() };

    const finish = (status: AgentTaskResult['status'], summary: string): AgentTaskResult => {
      const result: AgentTaskResult = {
        taskId,
        status,
        summary,
        plan: plan ?? { taskId, goal: request, steps: [], mutating: false, createdAt: new Date().toISOString() },
        steps: stepResults,
        artifacts: artifacts.list(taskId),
        verification,
        warnings,
        errors,
        durationMs: Date.now() - started,
        reversible: artifacts.undoable,
        journalPath: journal.path,
      };
      this.states.set(taskId, status);
      this.history.push({ taskId, goal: request, status, durationMs: result.durationMs, at: new Date().toISOString() });
      return result;
    };

    try {
      this.states.set(taskId, 'CREATED');
      await this.emit({ type: 'TASK_CREATED', taskId });
      this.states.set(taskId, 'PLANNING');
      await this.emit({ type: 'TASK_PLANNING', taskId });
      plan = opts.planOverride ?? this.planner.buildPlan(taskId, request);
      await this.emit({ type: 'TASK_PLANNED', taskId, plan });

      if (plan.steps.length > this.limits.maxSteps) {
        throw new AgentKitError('INVALID_INPUT', `Plan has ${plan.steps.length} steps; the limit is ${this.limits.maxSteps}.`);
      }

      if (opts.dryRun) {
        const report = this.dryRun(request);
        journal.append({
          taskId,
          at: new Date().toISOString(),
          tool: 'dry-run',
          action: 'plan',
          permission: 'READ_ONLY',
          result: 'SUCCESS',
          durationMs: Date.now() - started,
          reversible: true,
        });
        return finish('COMPLETED', report.note);
      }

      this.states.set(taskId, 'EXECUTING');
      const executor = new ToolExecutor(this.toolRegistry, this.opts.registry, this.guard, this.runner, journal, {
        workspaceRoot: this.opts.workspaceRoot,
        userId: this.opts.userId,
        taskId,
        maxOutputBytes: this.limits.maxOutputBytes,
        signal: controller.signal,
        requireApproval: async (action, targets, reason) => {
          const record = await approvals.requestAndAwait({
            taskId,
            action,
            targets,
            reason,
            signal: controller.signal,
            onPending: (view) => {
              void this.emit({ type: 'TASK_WAITING_APPROVAL', taskId, approvalId: view.approvalId, reason: view.summary });
            },
          });
          void this.emit({ type: 'TASK_APPROVED', taskId, approvalId: record.id });
        },
        onArtifact: (a: ArtifactRecord) => artifacts.record(a),
        onBackup: (b: FileBackup) => recovery.capture(b),
      });

      const graph = new TaskGraph(plan.steps);
      const batches = graph.batches();
      let aborted = false;

      for (const batch of batches) {
        if (controller.signal.aborted) {
          aborted = true;
          break;
        }

        // Independent READ_ONLY steps may run concurrently (bounded, section 46);
        // mutating steps always run alone, sequentially.
        const readOnly = batch.filter((s) => s.kind === 'INSPECT' || s.kind === 'ANALYZE' || (s.kind === 'VERIFY' && !s.verify?.command));
        const mutating = batch.filter((s) => !readOnly.includes(s));

        if (readOnly.length > 0) {
          const capped = readOnly.slice(0, this.limits.maxConcurrentTools);
          if (capped.length < readOnly.length) {
            warnings.push(
              `Concurrency capped at ${this.limits.maxConcurrentTools}; ${readOnly.length - capped.length} read-only step(s) were not run in this batch.`
            );
          }
          const settled = await Promise.all(capped.map((s) => executor.executeStep(s)));
          stepResults.push(...settled);
          if (settled.some((r) => r.status === 'CANCELLED')) {
            aborted = true;
            break;
          }
        }

        for (const step of mutating) {
          if (controller.signal.aborted) {
            aborted = true;
            break;
          }
          let result = await executor.executeStep(step);
          let attempts = 1;
          while (result.status === 'FAILED' && attempts <= this.limits.maxRetriesPerStep && !controller.signal.aborted) {
            attempts += 1;
            await sleep(Math.min(500 * attempts, 2000));
            result = await executor.executeStep(step);
          }
          result.attempts = attempts;
          stepResults.push(result);

          if (result.status === 'CANCELLED') {
            aborted = true;
            break;
          }
          if (result.status === 'FAILED') {
            // A genuinely failed step stops the task (limit-bounded retries
            // already happened inside the loop). Continuing would risk
            // compounding damage on a broken plan.
            break;
          }
        }
        if (aborted) break;
      }

      // ---- Verification (no false success, sections 24–25) ----------------
      this.states.set(taskId, 'VERIFYING');
      await this.emit({ type: 'TASK_VERIFYING', taskId });
      verification = await this.verifyOutcome(plan, stepResults, controller.signal);

      const failedCount = stepResults.filter((s) => s.status === 'FAILED').length;
      const skippedCount = stepResults.filter((s) => s.status === 'SKIPPED').length;
      const cancelledStep = stepResults.some((s) => s.status === 'CANCELLED') || aborted;

      if (controller.signal.aborted || cancelledStep) {
        const result = finish('CANCELLED', 'Task cancelled.');
        await this.emit({ type: 'TASK_CANCELLED', taskId });
        return result;
      }
      if (failedCount === 0 && stepResults.length === plan.steps.length) {
        if (verification.verdict === 'VERIFIED') {
          const result = finish('COMPLETED', `Completed ${stepResults.length} step(s); verification passed.`);
          await this.emit({ type: 'TASK_COMPLETED', taskId, result });
          return result;
        }
        if (verification.verdict === 'UNVERIFIED' && !plan.mutating) {
          const result = finish('COMPLETED', `Completed ${stepResults.length} step(s); nothing required verification.`);
          await this.emit({ type: 'TASK_COMPLETED', taskId, result });
          return result;
        }
        // Mutating task whose verification failed or could not run: PARTIAL,
        // never a bare success (section 25).
        const result = finish(
          'PARTIAL',
          verification.verdict === 'FAILED'
            ? `Steps completed but verification FAILED — the change is not confirmed to work.`
            : `Steps completed but the result could not be verified (UNVERIFIED).`
        );
        await this.emit({ type: 'TASK_COMPLETED', taskId, result });
        return result;
      }

      const result = finish(
        'PARTIAL',
        `${stepResults.length - failedCount}/${plan.steps.length} steps succeeded` +
          (skippedCount > 0 ? ` (${skippedCount} skipped — they need model reasoning)` : '') +
          '. Remaining work was stopped.'
      );
      await this.emit({ type: 'TASK_COMPLETED', taskId, result });
      return result;
    } catch (err) {
      if (err instanceof AgentKitError && err.code === 'CANCELLED') {
        const result = finish('CANCELLED', 'Task cancelled.');
        await this.emit({ type: 'TASK_CANCELLED', taskId });
        return result;
      }
      if (err instanceof AgentKitError && (err.code === 'APPROVAL_REJECTED' || err.code === 'APPROVAL_EXPIRED')) {
        errors.push(`${err.code}: ${err.message}`);
        const result = finish('BLOCKED', `Blocked: ${err.message}`);
        await this.emit({ type: 'TASK_BLOCKED', taskId, reason: err.message });
        return result;
      }
      const message = err instanceof Error ? err.message : String(err);
      errors.push(message);
      const result = finish('FAILED', `Failed: ${message}`);
      await this.emit({ type: 'TASK_FAILED', taskId, error: message });
      return result;
    } finally {
      opts.signal?.removeEventListener('abort', onExternalAbort);
      this.controllers.delete(taskId);
      // Backups stay available for undo; only clear them if nothing was backed up.
      if (recovery.backupCount === 0) this.recoveries.delete(taskId);
    }
  }

  /** Section 36 — STOP actually stops: aborts the running task. */
  cancelTask(taskId: string): boolean {
    const controller = this.controllers.get(taskId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  /** Section 13/93 — undo a finished task: restore every captured backup. */
  async undoTask(taskId: string): Promise<Array<{ path: string; outcome: string; error?: string }>> {
    const recovery = this.recoveries.get(taskId);
    if (!recovery) return [];
    const results = await recovery.restoreAll();
    this.recoveries.delete(taskId);
    return results;
  }

  private async verifyOutcome(plan: TaskPlan, stepResults: StepResult[], signal: AbortSignal): Promise<VerificationReport> {
    const verifySteps = plan.steps.filter((s) => s.kind === 'VERIFY' && s.verify);
    if (verifySteps.length === 0) {
      // Nothing verifiable was planned. An unverified MUTATING task must never
      // read as verified; read-only tasks legitimately need no verification.
      return { verdict: 'UNVERIFIED', checks: [], at: new Date().toISOString() };
    }
    const checks = verifySteps.map((s) => ({ name: s.title, ...s.verify! }));
    const report = await this.verifier.verifyAll(checks, signal);
    const allSucceeded = stepResults.every((s) => s.status === 'SUCCESS' || s.status === 'SKIPPED');
    if (!allSucceeded) {
      return { ...report, verdict: 'FAILED' };
    }
    return report;
  }
}

function isTransient(error: string | undefined): boolean {
  if (!error) return false;
  const transient = ['TIMEOUT', 'PROCESS_FAILED', 'NETWORK_UNAVAILABLE', 'MODEL_FAILED'];
  return transient.some((code) => error.startsWith(code));
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}
