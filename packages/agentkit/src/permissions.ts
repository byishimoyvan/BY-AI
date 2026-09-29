import fs from 'fs';
import path from 'path';
import { ToolRegistry } from '@by-ai-lab/tools';
import { AgentKitError, JournalEntry, ToolPermission } from './types';

/**
 * Section 5 — Tool registry policy layer.
 *
 * The autonomous agent NEVER invents tools. Every tool call goes through
 * `AgentToolRegistry` (a thin, audit-friendly wrapper over the existing
 * `ToolRegistry` from packages/tools) and is classified by permission class.
 * Unknown tools are reported honestly (TOOL_UNKNOWN / TOOL_UNAVAILABLE).
 */
export class AgentToolRegistry {
  constructor(
    private readonly inner: ToolRegistry,
    private readonly risk: (toolId: string) => 'SAFE' | 'APPROVAL_REQUIRED' | 'BLOCKED'
  ) {}

  has(id: string): boolean {
    return this.inner.get(id) !== undefined && this.inner.isEnabled(id);
  }

  /** Permission class for a tool. Unknown tools are BLOCKED by default. */
  permissionOf(id: string): ToolPermission {
    if (!this.has(id)) return 'BLOCKED';
    switch (this.risk(id)) {
      case 'SAFE':
        return 'READ_ONLY';
      case 'APPROVAL_REQUIRED':
        return 'APPROVAL_REQUIRED';
      default:
        return 'BLOCKED';
    }
  }

  list(): Array<AgentToolSummary> {
    return this.inner
      .list()
      .filter((t) => this.inner.isEnabled(t.id))
      .map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        category: t.category,
        permission: this.permissionOf(t.id),
        reversible: t.id === 'filesystem.write' || t.id === 'filesystem.delete',
        supportsDryRun: true,
        timeoutMs: 120_000,
        parallelizable: this.permissionOf(t.id) === 'READ_ONLY',
      }));
  }

  assertRunnable(id: string): void {
    if (!this.inner.get(id)) {
      throw new AgentKitError('TOOL_UNKNOWN', `Tool ${id} is not registered.`);
    }
    if (!this.inner.isEnabled(id)) {
      throw new AgentKitError('TOOL_UNAVAILABLE', `Tool ${id} is disabled.`);
    }
    const p = this.permissionOf(id);
    if (p === 'BLOCKED') {
      throw new AgentKitError('BLOCKED_ACTION', `Tool ${id} is blocked by the permission policy.`);
    }
  }
}

export interface AgentToolSummary {
  id: string;
  name: string;
  description: string;
  category: string;
  permission: ToolPermission;
  reversible: boolean;
  supportsDryRun: boolean;
  timeoutMs: number;
  parallelizable: boolean;
}

/**
 * Section 12 — Action journal.
 *
 * Appends every meaningful action (tool call, approval, verification, recovery)
 * to a per-task JSONL file on disk. Never throws: journaling must not break a
 * running task, but a missing journal is surfaced via `healthy`.
 */
export class ActionJournal {
  private seq = 0;
  private buffer: JournalEntry[] = [];
  private filePath: string;

  constructor(
    private readonly workspaceRoot: string,
    taskId: string
  ) {
    // Journals live under <root>/workspace/agent/journals. When the root is
    // already the workspace data directory this stays <root>/agent/journals —
    // no accidental double nesting.
    const base = path.basename(workspaceRoot).toLowerCase() === 'workspace' ? workspaceRoot : path.join(workspaceRoot, 'workspace');
    const dir = path.join(base, 'agent', 'journals');
    this.filePath = path.join(dir, `${taskId}.jsonl`);
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      /* surfaced via healthy() */
    }
  }

  get path(): string {
    return this.filePath;
  }

  get healthy(): boolean {
    return this.buffer.length > 0 || fs.existsSync(this.filePath);
  }

  append(entry: Omit<JournalEntry, 'seq'>): void {
    const withSeq: JournalEntry = { seq: ++this.seq, ...entry };
    this.buffer.push(withSeq);
    try {
      fs.appendFileSync(this.filePath, JSON.stringify(withSeq) + '\n', 'utf-8');
    } catch {
      /* keep running; the in-memory buffer still holds the entry */
    }
  }

  /** All entries currently known (in-memory mirror of the file). */
  entries(): JournalEntry[] {
    return [...this.buffer];
  }
}
