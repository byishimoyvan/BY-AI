import { ApprovalRecord, ApprovalServiceLike } from '@by-ai-lab/security';
import { AgentKitError, ApprovalBinding, ApprovalRequestView } from './types';

/**
 * Sections 18–19, 58–59 — Approval manager.
 *
 * Extends the existing approval system (packages/security approvals.ts) with
 * the Phase 75 requirements:
 *
 *  - batching: related writes to multiple files become ONE approval
 *  - binding: an approval covers exactly (taskId, action, targets); a captured
 *    approval cannot authorize a different action, target set, or task
 *  - expiry: requests carry a TTL; expired requests can never execute
 *  - rejection: a rejected approval aborts the pending action cleanly
 */
export class ApprovalManager {
  constructor(
    private readonly service: ApprovalServiceLike,
    private readonly userId: string,
    private readonly ttlMs: number = 10 * 60 * 1000
  ) {}

  /**
   * Batch N related targets into one approval request and WAIT for the
   * decision. Resolves with the record when approved; throws a structured
   * error on rejection, expiry or cancel.
   */
  async requestAndAwait(opts: {
    taskId: string;
    action: string;
    targets: string[];
    reason: string;
    signal?: AbortSignal;
    onPending?: (view: ApprovalRequestView) => void;
  }): Promise<ApprovalRecord> {
    const { taskId, action, targets, reason } = opts;

    // Binding is captured BEFORE the user decides: the record created below
    // stores the redacted input, and we verify targets against it after.
    const record = await this.service.create({
      userId: this.userId,
      sessionId: taskId,
      toolId: action,
      risk: 'APPROVAL_REQUIRED',
      reason,
      input: { taskId, action, targets },
      ttlMs: this.ttlMs,
    });

    opts.onPending?.({
      approvalId: record.id,
      taskId,
      action,
      summary: reason,
      targets,
      reason,
      createdAt: record.createdAt.toISOString(),
      expiresAt: record.expiresAt.toISOString(),
    });

    const decision = await this.awaitDecision(record.id, opts.signal);
    if (decision === 'APPROVED') {
      const binding: ApprovalBinding = { taskId, action, targets };
      this.verifyBinding(record, binding);
      return record;
    }
    if (decision === 'REJECTED') {
      throw new AgentKitError('APPROVAL_REJECTED', 'The user rejected this action.');
    }
    throw new AgentKitError('APPROVAL_EXPIRED', 'The approval request expired before a decision.');
  }

  private async awaitDecision(approvalId: string, signal?: AbortSignal): Promise<'APPROVED' | 'REJECTED' | 'EXPIRED'> {
    const pollMs = 300;
    const deadline = Date.now() + this.ttlMs + 5_000;
    while (Date.now() < deadline) {
      if (signal?.aborted) {
        // Best-effort cancel so the pending request does not linger forever.
        await this.service.cancel(approvalId, this.userId).catch(() => {});
        throw new AgentKitError('CANCELLED', 'Cancelled while waiting for approval.');
      }
      const record = await this.service.getOrThrow(approvalId);
      if (record.status === 'APPROVED') return 'APPROVED';
      if (record.status === 'REJECTED' || record.status === 'CANCELLED') return 'REJECTED';
      if (record.status === 'EXPIRED') return 'EXPIRED';
      await new Promise((res) => setTimeout(res, pollMs));
    }
    return 'EXPIRED';
  }

  /**
   * Approval binding check: the captured decision must cover exactly this
   * (taskId, action, targets). Anything else is FORBIDDEN.
   */
  private verifyBinding(record: ApprovalRecord, binding: ApprovalBinding): void {
    if (record.toolId !== binding.action) {
      throw new AgentKitError('PERMISSION_DENIED', 'Approval was captured for a different action.');
    }
    const input = record.input as { taskId?: string; targets?: string[] } | null;
    if (!input || input.taskId !== binding.taskId) {
      throw new AgentKitError('PERMISSION_DENIED', 'Approval was captured for a different task.');
    }
    const approvedTargets = Array.isArray(input.targets) ? input.targets : [];
    if (approvedTargets.length !== binding.targets.length || approvedTargets.some((t, i) => t !== binding.targets[i])) {
      throw new AgentKitError('PERMISSION_DENIED', 'Approval was captured for different targets.');
    }
  }
}
