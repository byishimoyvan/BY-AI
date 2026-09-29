/**
 * Phase 75 shared domain types. Everything is strongly typed so the runtime,
 * CLI and desktop surfaces consume one consistent vocabulary.
 */

// ---------------------------------------------------------------------------
// Tool permission classes (aligns 1:1 with packages/security RiskLevel)
// ---------------------------------------------------------------------------

export type ToolPermission = 'READ_ONLY' | 'APPROVAL_REQUIRED' | 'BLOCKED';

// ---------------------------------------------------------------------------
// Structured errors (section 78)
// ---------------------------------------------------------------------------

export type AgentKitErrorCode =
  | 'TOOL_UNAVAILABLE'
  | 'TOOL_UNKNOWN'
  | 'PERMISSION_DENIED'
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_EXPIRED'
  | 'APPROVAL_REJECTED'
  | 'PATH_NOT_ALLOWED'
  | 'PATH_PROTECTED'
  | 'HOST_OUTSIDE_WORKSPACE'
  | 'COMMAND_BLOCKED'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'MODEL_UNAVAILABLE'
  | 'MODEL_FAILED'
  | 'PROCESS_FAILED'
  | 'VERIFICATION_FAILED'
  | 'RECOVERY_FAILED'
  | 'BLOCKED_ACTION'
  | 'NETWORK_UNAVAILABLE'
  | 'INVALID_INPUT'
  | 'INTERNAL';

export class AgentKitError extends Error {
  constructor(
    public readonly code: AgentKitErrorCode,
    message: string,
    public readonly recoverable: boolean = false
  ) {
    super(message);
    this.name = 'AgentKitError';
  }
}

// ---------------------------------------------------------------------------
// Tool registry (sections 4–6)
// ---------------------------------------------------------------------------

export interface AgentToolMeta {
  id: string;
  name: string;
  description: string;
  category: string;
  permission: ToolPermission;
  reversible: boolean;
  supportsDryRun: boolean;
  timeoutMs: number;
  /** Read-only tools may run concurrently inside one step. */
  parallelizable: boolean;
  enabled: boolean;
  platform: string;
}

// ---------------------------------------------------------------------------
// Journal / artifacts / recovery (sections 11–13)
// ---------------------------------------------------------------------------

export interface JournalEntry {
  seq: number;
  taskId: string;
  stepId?: string;
  at: string;
  tool: string;
  action: string;
  permission: ToolPermission;
  approvalId?: string;
  target?: string;
  result: 'SUCCESS' | 'FAILED' | 'BLOCKED' | 'CANCELLED' | 'TIMEOUT';
  durationMs: number;
  reversible: boolean;
  artifact?: string;
  error?: string;
}

export interface FileBackup {
  /** Absolute path of the file that was changed. */
  path: string;
  /** Prior content; null when the file did not exist (a creation). */
  previousContent: string | null;
  backedUpAt: string;
}

export interface ArtifactRecord {
  path: string;
  change: 'created' | 'modified' | 'deleted' | 'restored';
  taskId: string;
  stepId?: string;
  at: string;
  undoable: boolean;
}

// ---------------------------------------------------------------------------
// Planner / graph / runtime (sections 14–17)
// ---------------------------------------------------------------------------

export type TaskKind = 'INSPECT' | 'ANALYZE' | 'EDIT' | 'COMMAND' | 'VERIFY';

export interface PlanStep {
  id: string;
  title: string;
  kind: TaskKind;
  /** Deterministic steps reference a tool; kind-less steps need the model. */
  tool?: string;
  /** Arguments for the deterministic tool (safe, fixed — never model-invented at run time). */
  args?: Record<string, unknown>;
  /** For EDIT steps: the exact new content supplied at plan time. */
  content?: string;
  /** For COMMAND steps: the exact command supplied at plan time. */
  command?: string;
  /** Steps that must finish before this one starts. */
  dependsOn: string[];
  /** Verification expectations evaluated after a VERIFY step. */
  verify?: { kind: 'fileExists' | 'fileContains' | 'commandExitZero'; path?: string; needle?: string; command?: string };
}

export interface TaskPlan {
  taskId: string;
  goal: string;
  steps: PlanStep[];
  /** True when this plan performs any modification (EDIT / COMMAND / delete). */
  mutating: boolean;
  createdAt: string;
}

export type TaskState =
  | 'CREATED'
  | 'PLANNING'
  | 'WAITING_APPROVAL'
  | 'EXECUTING'
  | 'VERIFYING'
  | 'RECOVERY'
  | 'COMPLETED'
  | 'PARTIAL'
  | 'FAILED'
  | 'CANCELLED'
  | 'BLOCKED'
  | 'TIMEOUT';

export interface TaskLimits {
  maxSteps: number;
  maxRetriesPerStep: number;
  maxRecoveryAttempts: number;
  maxTaskTimeMs: number;
  maxOutputBytes: number;
  maxConcurrentTools: number;
}

export const DEFAULT_TASK_LIMITS: TaskLimits = {
  maxSteps: 50,
  maxRetriesPerStep: 2,
  maxRecoveryAttempts: 2,
  maxTaskTimeMs: 10 * 60 * 1000,
  maxOutputBytes: 512 * 1024,
  maxConcurrentTools: 4,
};

export interface StepResult {
  stepId: string;
  /** Human-readable step title (mirrors PlanStep.title for UIs). */
  title?: string;
  status: 'SUCCESS' | 'FAILED' | 'SKIPPED' | 'CANCELLED' | 'TIMEOUT';
  output?: unknown;
  error?: string;
  durationMs: number;
  attempts: number;
}

export interface AgentTaskResult {
  taskId: string;
  status: 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'CANCELLED' | 'TIMEOUT' | 'BLOCKED';
  summary: string;
  plan: TaskPlan;
  steps: StepResult[];
  artifacts: ArtifactRecord[];
  verification: VerificationReport | null;
  warnings: string[];
  errors: string[];
  durationMs: number;
  reversible: boolean;
  journalPath: string;
}

export type AgentTaskEvent =
  | { type: 'TASK_CREATED'; taskId: string }
  | { type: 'TASK_PLANNING'; taskId: string }
  | { type: 'TASK_PLANNED'; taskId: string; plan: TaskPlan }
  | { type: 'TASK_STEP_STARTED'; taskId: string; stepId: string; title: string }
  | { type: 'TASK_STEP_COMPLETED'; taskId: string; stepId: string; status: StepResult['status'] }
  | { type: 'TASK_WAITING_APPROVAL'; taskId: string; approvalId: string; reason: string }
  | { type: 'TASK_APPROVED'; taskId: string; approvalId: string }
  | { type: 'TASK_REJECTED'; taskId: string; approvalId: string }
  | { type: 'TASK_VERIFYING'; taskId: string }
  | { type: 'TASK_RECOVERY'; taskId: string; stepId: string; attempt: number }
  | { type: 'TASK_COMPLETED'; taskId: string; result: AgentTaskResult }
  | { type: 'TASK_FAILED'; taskId: string; error: string }
  | { type: 'TASK_CANCELLED'; taskId: string }
  | { type: 'TASK_BLOCKED'; taskId: string; reason: string }
  | { type: 'TASK_TIMEOUT'; taskId: string };

export type TaskEventListener = (event: AgentTaskEvent) => void | Promise<void>;

// ---------------------------------------------------------------------------
// Approval binding (sections 18–19, 58–59)
// ---------------------------------------------------------------------------

export interface ApprovalRequestView {
  approvalId: string;
  taskId: string;
  /** Stable action class: e.g. "filesystem.write", "command.run". */
  action: string;
  /** Human summary: files, commands, reason. */
  summary: string;
  targets: string[];
  reason: string;
  createdAt: string;
  expiresAt: string;
}

export interface ApprovalBinding {
  taskId: string;
  action: string;
  /** Exact targets (normalized paths / command string) the approval covers. */
  targets: string[];
}

// ---------------------------------------------------------------------------
// Verification (sections 24–25)
// ---------------------------------------------------------------------------

export interface VerificationCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface VerificationReport {
  verdict: 'VERIFIED' | 'FAILED' | 'UNVERIFIED';
  checks: VerificationCheck[];
  at: string;
}

// ---------------------------------------------------------------------------
// Dry run (section 20)
// ---------------------------------------------------------------------------

export interface DryRunReport {
  goal: string;
  steps: Array<{ id: string; title: string; tool?: string; kind: TaskKind; mutating: boolean }>;
  mutating: boolean;
  approvalsNeeded: Array<{ action: string; targets: string[] }>;
  note: string;
}
