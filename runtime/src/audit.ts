import { SecretRedactor } from '@by-ai-lab/security';
import { StateStore } from './state';

export type AuditResult = 'SUCCESS' | 'FAILED' | 'REJECTED' | 'BLOCKED';
export type AuditApproval = 'NOT_REQUIRED' | 'AUTO' | 'APPROVED' | 'REJECTED';

export interface AuditEntry {
  id: string;
  timestamp: string;
  user: string;
  device: string;
  environment: string;
  action: string;
  tool?: string;
  arguments?: unknown;
  approval?: AuditApproval;
  result: AuditResult;
  durationMs?: number;
  error?: string;
}

export interface AuditLogPersistence {
  load(): AuditEntry[];
  save(entries: AuditEntry[]): void;
}

const AUDIT_KEY = 'audit.log';

/**
 * Redacted activity log for device control and management. Every entry stores
 * its arguments through the shared SecretRedactor so credentials, tokens and
 * API keys never reach the audit trail. Audits the WHO (user), WHAT (action +
 * redacted arguments), WHERE (device + network environment), WHEN and RESULT.
 */
export class ActivityAuditLog {
  private entries: AuditEntry[] = [];

  constructor(
    private opts: { maxEntries?: number; persistence?: AuditLogPersistence },
    private state?: StateStore
  ) {
    if (opts.persistence) {
      this.entries = opts.persistence.load().slice(0, opts.maxEntries ?? 500);
    } else if (state) {
      this.entries = state.get<AuditEntry[]>(AUDIT_KEY, []);
    }
  }

  record(entry: Omit<AuditEntry, 'id' | 'timestamp'>): AuditEntry {
    const full: AuditEntry = {
      ...entry,
      id: `aud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      arguments: entry.arguments === undefined ? undefined : SecretRedactor.redact(entry.arguments),
      error: entry.error ? SecretRedactor.redactString(entry.error) : undefined,
    };
    this.entries = [full, ...this.entries].slice(0, this.opts.maxEntries ?? 500);
    this.persist();
    return full;
  }

  list(limit?: number): AuditEntry[] {
    return limit ? this.entries.slice(0, limit) : this.entries.slice();
  }

  clear(): number {
    const count = this.entries.length;
    this.entries = [];
    this.persist();
    return count;
  }

  private persist() {
    if (this.state) this.state.set(AUDIT_KEY, this.entries);
    this.opts.persistence?.save(this.entries);
  }
}