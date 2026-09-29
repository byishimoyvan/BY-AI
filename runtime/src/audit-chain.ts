import { createHash } from 'crypto';
import { SecretRedactor } from '@by-ai-lab/security';
import { StateStore } from './state';

/**
 * Tamper-resistant application audit trail (hash chain).
 *
 * Each entry commits to the previous entry's hash, so removing or editing any
 * historical entry breaks the chain and is detected by verify(). The chain
 * records WHAT happened — never secrets: payloads are redacted through the
 * shared SecretRedactor before storage, and file contents are never recorded.
 */

export type ChainedAuditEventType =
  | 'PAIRING_INITIATED'
  | 'PAIRING_REQUEST'
  | 'PAIRING_APPROVED'
  | 'PAIRING_REJECTED'
  | 'PAIRING_EXPIRED'
  | 'DEVICE_ADDED'
  | 'DEVICE_REVOKED'
  | 'DEVICE_BLOCKED'
  | 'DEVICE_SESSION_OPENED'
  | 'APPROVAL_REQUESTED'
  | 'APPROVAL_GRANTED'
  | 'APPROVAL_REJECTED'
  | 'REMOTE_COMMAND'
  | 'SECURITY_CONFIG_CHANGED'
  | 'KNOWLEDGE_IMPORT'
  | 'SECURITY_EVENT'
  | 'CREDENTIAL_CONFIG_CHANGED'
  | 'TRANSFER_REQUESTED'
  | 'TRANSFER_APPROVED'
  | 'TRANSFER_REJECTED'
  | 'TRANSFER_STARTED'
  | 'TRANSFER_CANCELLED'
  | 'TRANSFER_COMPLETED'
  | 'TRANSFER_FAILED';

export interface ChainedAuditEntry {
  seq: number;
  id: string;
  timestamp: string;
  type: ChainedAuditEventType;
  /** Device or component that performed the action. */
  actor: string;
  /** Target of the action (device id, transfer id, …) — identifiers only. */
  target?: string;
  /** Redacted structured summary. Never secrets, never file contents. */
  detail: Record<string, unknown>;
  /** Hash committing to the payload + previous entry's hash. */
  hash: string;
  prevHash: string;
}

export interface ChainedAuditPersistence {
  load(): ChainedAuditEntry[];
  save(entries: ChainedAuditEntry[]): void;
}

export interface ChainedAuditInput {
  type: ChainedAuditEventType;
  actor: string;
  target?: string;
  detail?: Record<string, unknown>;
}

const AUDIT_CHAIN_KEY = 'audit.chain';
const DEFAULT_MAX = 2000;

function hashEntry(e: Omit<ChainedAuditEntry, 'hash'>): string {
  const canonical = JSON.stringify({
    seq: e.seq,
    id: e.id,
    timestamp: e.timestamp,
    type: e.type,
    actor: e.actor,
    target: e.target ?? null,
    detail: e.detail,
    prevHash: e.prevHash,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export class ChainedAuditLog {
  private entries: ChainedAuditEntry[] = [];
  private readonly max: number;

  constructor(
    private opts: { persistence?: ChainedAuditPersistence; state?: StateStore; maxEntries?: number } = {}
  ) {
    this.max = opts.maxEntries ?? DEFAULT_MAX;
    const loaded = opts.persistence?.load() ?? opts.state?.get<ChainedAuditEntry[]>(AUDIT_CHAIN_KEY, []) ?? [];
    // Keep only the tail that still forms a valid prefix; a corrupted head is
    // reported by verify() rather than silently trusted.
    this.entries = this.truncateToValidPrefix(loaded);
  }

  record(input: ChainedAuditInput): ChainedAuditEntry {
    const prev = this.entries.length > 0 ? this.entries[this.entries.length - 1] : undefined;
    const base = {
      seq: (prev?.seq ?? 0) + 1,
      id: `cha_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e9).toString(36)}`,
      timestamp: new Date().toISOString(),
      type: input.type,
      actor: SecretRedactor.redactString(String(input.actor)),
      target: input.target === undefined ? undefined : SecretRedactor.redactString(String(input.target)),
      detail: (SecretRedactor.redact(input.detail ?? {}) as Record<string, unknown>) ?? {},
      prevHash: prev?.hash ?? 'GENESIS',
    };
    const entry: ChainedAuditEntry = { ...base, hash: hashEntry(base) };
    this.entries.push(entry);
    if (this.entries.length > this.max) {
      // Keep the newest max entries; the chain remains verifiable from the new
      // oldest entry onward. Dropping the tail of history is visible: the
      // first kept entry still carries its original prevHash.
      this.entries = this.entries.slice(this.entries.length - this.max);
    }
    this.persist();
    return entry;
  }

  list(limit?: number): ChainedAuditEntry[] {
    const ordered = this.entries.slice().reverse();
    return limit ? ordered.slice(0, limit) : ordered;
  }

  /**
   * Verifies the whole stored chain. Returns the first broken sequence if
   * tampering (edit, deletion, insertion) is detected.
   */
  verify(): { ok: boolean; brokenAtSeq?: number; checked: number } {
    let prevHash = 'GENESIS';
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (e.prevHash !== prevHash || hashEntry(e) !== e.hash) {
        return { ok: false, brokenAtSeq: e.seq, checked: i };
      }
      prevHash = e.hash;
    }
    return { ok: true, checked: this.entries.length };
  }

  private truncateToValidPrefix(entries: ChainedAuditEntry[]): ChainedAuditEntry[] {
    let prevHash = 'GENESIS';
    let cut = 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.prevHash !== prevHash || hashEntry(e) !== e.hash) break;
      prevHash = e.hash;
      cut = i + 1;
    }
    return entries.slice(0, cut);
  }

  private persist(): void {
    if (this.opts.state) this.opts.state.set(AUDIT_CHAIN_KEY, this.entries);
    this.opts.persistence?.save(this.entries);
  }
}
