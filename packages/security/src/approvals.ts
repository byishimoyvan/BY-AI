import { PrismaClient } from '@by-ai-lab/database';
import { redact } from './redact';

export interface ApprovalRecord {
  id: string;
  userId: string;
  sessionId: string | null;
  toolId: string;
  risk: string;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'CANCELLED';
  input: unknown;
  createdAt: Date;
  expiresAt: Date;
}

/**
 * Unified approval service interface used by the agent engine, CLI, desktop
 * and optional web panel. Every implementation applies the same decision
 * semantics (owner checks, pending-only transitions, expiry) and stores
 * redacted input.
 */
export interface ApprovalServiceLike {
  create(opts: {
    userId: string;
    sessionId?: string;
    toolId: string;
    risk: string;
    reason: string;
    input: unknown;
    ttlMs?: number;
  }): Promise<ApprovalRecord>;
  findPendingForUser(userId: string): Promise<ApprovalRecord[]>;
  getOrThrow(id: string): Promise<ApprovalRecord>;
  approve(id: string, userId: string): Promise<ApprovalRecord>;
  reject(id: string, userId: string): Promise<ApprovalRecord>;
  cancel(id: string, userId: string): Promise<ApprovalRecord>;
}

export class ApprovalService implements ApprovalServiceLike {
  constructor(private db: PrismaClient) {}

  async create(
    opts: {
      userId: string;
      sessionId?: string;
      toolId: string;
      risk: string;
      reason: string;
      input: unknown;
      ttlMs?: number;
    }
  ): Promise<ApprovalRecord> {
    const created = await this.db.approvalRequest.create({
      data: {
        userId: opts.userId,
        sessionId: opts.sessionId,
        toolId: opts.toolId,
        risk: opts.risk,
        reason: opts.reason,
        input: redact(opts.input) as object,
        status: 'PENDING',
        expiresAt: new Date(Date.now() + (opts.ttlMs ?? 10 * 60 * 1000)),
      },
    });

    return this.toRecord(created);
  }

  async findPendingForUser(userId: string): Promise<ApprovalRecord[]> {
    const rows = await this.db.approvalRequest.findMany({
      where: { userId, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(this.toRecord);
  }

  async getOrThrow(id: string): Promise<ApprovalRecord> {
    const row = await this.db.approvalRequest.findUnique({ where: { id } });
    if (!row) throw new ApprovalError('NOT_FOUND', `Approval request ${id} not found`);
    return this.toRecord(row);
  }

  private async ownerCheck(id: string, userId: string): Promise<ApprovalRecord> {
    const row = await this.db.approvalRequest.findUnique({ where: { id } });
    if (!row) throw new ApprovalError('NOT_FOUND', `Approval request ${id} not found`);
    if (row.userId !== userId) {
      throw new ApprovalError('FORBIDDEN', 'You are not allowed to act on this approval request');
    }
    if (row.status !== 'PENDING') {
      throw new ApprovalError('NOT_PENDING', `Approval request is already ${row.status}`);
    }
    if (row.expiresAt < new Date()) {
      const updated = await this.db.approvalRequest.update({
        where: { id },
        data: { status: 'EXPIRED' },
      });
      throw new ApprovalError('EXPIRED', 'Approval request has expired', this.toRecord(updated));
    }
    return this.toRecord(row);
  }

  async approve(id: string, userId: string): Promise<ApprovalRecord> {
    await this.ownerCheck(id, userId);
    const updated = await this.db.approvalRequest.update({
      where: { id },
      data: { status: 'APPROVED' },
    });
    return this.toRecord(updated);
  }

  async reject(id: string, userId: string): Promise<ApprovalRecord> {
    await this.ownerCheck(id, userId);
    const updated = await this.db.approvalRequest.update({
      where: { id },
      data: { status: 'REJECTED' },
    });
    return this.toRecord(updated);
  }

  async cancel(id: string, userId: string): Promise<ApprovalRecord> {
    const row = await this.db.approvalRequest.findUnique({ where: { id } });
    if (!row) throw new ApprovalError('NOT_FOUND', `Approval request ${id} not found`);
    if (row.userId !== userId) throw new ApprovalError('FORBIDDEN', 'Not allowed');
    const updated = await this.db.approvalRequest.update({
      where: { id },
      data: { status: 'CANCELLED' },
    });
    return this.toRecord(updated);
  }

  private toRecord(row: {
    id: string;
    userId: string;
    sessionId: string | null;
    toolId: string;
    risk: string;
    reason: string;
        status: string;
        input: unknown;
        createdAt: Date;
        expiresAt: Date;
      }): ApprovalRecord {
    return {
      id: row.id,
      userId: row.userId,
      sessionId: row.sessionId,
      toolId: row.toolId,
      risk: row.risk,
      reason: row.reason,
      status: row.status as ApprovalRecord['status'],
      input: redact(row.input),
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
    };
  }
}

export class ApprovalError extends Error {
  constructor(
    public code: string,
    message: string,
    public record?: ApprovalRecord
  ) {
    super(message);
    this.name = 'ApprovalError';
  }
}

export interface ApprovalsPersistence {
  load(): ApprovalRecord[];
  save(records: ApprovalRecord[]): void;
}

function toStoreForm(record: ApprovalRecord): ApprovalRecord {
  return {
    ...record,
    input: redact(record.input),
    createdAt: new Date(record.createdAt),
    expiresAt: new Date(record.expiresAt),
  };
}

function now(): number {
  return Date.now();
}

/**
 * In-memory (optionally file-persisted) approval service.
 *
 * Used when the configured database is offline so the CLI/local runtime can
 * still enforce the exact same approval policy. Never bypasses the policy:
 * owners are checked, only PENDING requests can transition, expired requests
 * auto-expire, and inputs are redacted before storage.
 */
export class MemoryApprovalService implements ApprovalServiceLike {
  private records = new Map<string, ApprovalRecord>();

  constructor(private persistence?: ApprovalsPersistence) {
    if (persistence) {
      for (const r of persistence.load()) {
        if (r.status === 'PENDING' && new Date(r.expiresAt).getTime() <= now()) {
          this.records.set(r.id, { ...r, status: 'EXPIRED' });
        } else {
          this.records.set(r.id, r);
        }
      }
    }
  }

  private persist() {
    this.persistence?.save(Array.from(this.records.values()).map(toStoreForm));
  }

  async create(opts: {
    userId: string;
    sessionId?: string;
    toolId: string;
    risk: string;
    reason: string;
    input: unknown;
    ttlMs?: number;
  }): Promise<ApprovalRecord> {
    const record: ApprovalRecord = {
      id: `apr_${now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      userId: opts.userId,
      sessionId: opts.sessionId ?? null,
      toolId: opts.toolId,
      risk: opts.risk,
      reason: opts.reason,
      status: 'PENDING',
      input: redact(opts.input),
      createdAt: new Date(),
      expiresAt: new Date(now() + (opts.ttlMs ?? 10 * 60 * 1000)),
    };
    this.records.set(record.id, record);
    this.persist();
    return record;
  }

  async findPendingForUser(userId: string): Promise<ApprovalRecord[]> {
    return Array.from(this.records.values())
      .filter((r) => r.userId === userId && r.status === 'PENDING')
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async getOrThrow(id: string): Promise<ApprovalRecord> {
    const record = this.records.get(id);
    if (!record) throw new ApprovalError('NOT_FOUND', `Approval request ${id} not found`);
    if (record.status === 'PENDING' && new Date(record.expiresAt).getTime() <= now()) {
      const updated = { ...record, status: 'EXPIRED' as const };
      this.records.set(id, updated);
      this.persist();
      return updated;
    }
    return record;
  }

  private async ownerCheck(id: string, userId: string): Promise<ApprovalRecord> {
    const record = await this.getOrThrow(id);
    if (record.userId !== userId) {
      throw new ApprovalError('FORBIDDEN', 'You are not allowed to act on this approval request');
    }
    if (record.status !== 'PENDING') {
      throw new ApprovalError('NOT_PENDING', `Approval request is already ${record.status}`);
    }
    return record;
  }

  async approve(id: string, userId: string): Promise<ApprovalRecord> {
    await this.ownerCheck(id, userId);
    const updated = { ...this.records.get(id)!, status: 'APPROVED' as const };
    this.records.set(id, updated);
    this.persist();
    return updated;
  }

  async reject(id: string, userId: string): Promise<ApprovalRecord> {
    await this.ownerCheck(id, userId);
    const updated = { ...this.records.get(id)!, status: 'REJECTED' as const };
    this.records.set(id, updated);
    this.persist();
    return updated;
  }

  async cancel(id: string, userId: string): Promise<ApprovalRecord> {
    const record = this.records.get(id);
    if (!record) throw new ApprovalError('NOT_FOUND', `Approval request ${id} not found`);
    if (record.userId !== userId) throw new ApprovalError('FORBIDDEN', 'Not allowed');
    const updated = { ...record, status: 'CANCELLED' as const };
    this.records.set(id, updated);
    this.persist();
    return updated;
  }

  pending(): ApprovalRecord[] {
    return Array.from(this.records.values()).filter((r) => r.status === 'PENDING');
  }
}