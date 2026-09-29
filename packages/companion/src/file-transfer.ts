import { createHash, randomBytes } from 'crypto';

/**
 * Secure file transfer between a paired phone and the desktop.
 *
 * Hard rules (spec 24 / phase 71):
 *  - NO unrestricted filesystem access, NO browsing, NO silent transfers;
 *  - the sender selects ONE file and states its destination explicitly;
 *  - the receiving user sees FILE / SIZE / FROM / DESTINATION and must
 *    explicitly ACCEPT or REJECT before a single byte moves;
 *  - every transfer has an ID, an expiry, an authorization state machine and
 *    an audit trail (contents are NEVER recorded — only metadata);
 *  - integrity is enforced by SHA-256 over the exact transferred bytes,
 *    recomputed by the relay as chunks pass through; a mismatch fails the
 *    transfer and the receiver discards the partial data;
 *  - replayed decisions, expired requests, oversized files and unknown
 *    devices are rejected.
 *
 * Transport note (honest): messages travel over the user's own LAN relay with
 * device bearer-token authentication. Payload confidentiality on the wire is
 * a documented limitation (TLS on the relay is a listed next action); this
 * module enforces authorization, consent, limits, integrity and audit.
 */

export type FileTransferStatus =
  | 'REQUESTED'
  | 'APPROVED'
  | 'TRANSFERRING'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'FAILED'
  | 'REJECTED';

export interface FileTransferRequest {
  transferId: string;
  /** Device id of the sender (desktop). */
  fromDeviceId: string;
  /** Device id of the receiver (phone). */
  toDeviceId: string;
  filename: string;
  size: number;
  /** SHA-256 of the FULL file, hex, as declared by the sender. */
  sha256: string;
  createdAt: string;
  expiresAt: string;
  status: FileTransferStatus;
  /** Machine-readable failure/decline reason, safe to display. */
  reason?: string;
  /** Number of bytes accepted so far (relay-side accounting). */
  bytesReceived: number;
}

export interface FileTransferLimits {
  maxFileSizeBytes: number;
  /** How long an unanswered offer lives before it EXPIRES. */
  requestTtlMs: number;
  /** How long an approved transfer may keep receiving chunks. */
  transferTtlMs: number;
  maxConcurrentActive: number;
  /** Chunk size the desktop must use (relay enforces). */
  chunkSizeBytes: number;
}

export const DEFAULT_FILE_TRANSFER_LIMITS: FileTransferLimits = {
  maxFileSizeBytes: 25 * 1024 * 1024, // 25 MB
  requestTtlMs: 2 * 60_000,
  transferTtlMs: 5 * 60_000,
  maxConcurrentActive: 3,
  chunkSizeBytes: 64 * 1024,
};

export interface FileTransferEvents {
  onEvent?: (event: {
    kind:
      | 'REQUESTED'
      | 'OFFERED'
      | 'APPROVED'
      | 'REJECTED'
      | 'CANCELLED'
      | 'EXPIRED'
      | 'STARTED'
      | 'COMPLETED'
      | 'FAILED';
    transfer: FileTransferRequest;
  }) => void;
}

export interface FileTransferAuditLike {
  record(entry: {
    action: string;
    device?: string;
    arguments?: unknown;
    result: 'SUCCESS' | 'FAILED' | 'REJECTED' | 'BLOCKED';
    error?: string;
  }): unknown;
}

export interface FileTransferManagerOptions {
  limits?: Partial<FileTransferLimits>;
  events?: FileTransferEvents;
  audit?: FileTransferAuditLike;
  now?: () => number;
}

export type FileTransferErrorCode =
  | 'NOT_FOUND'
  | 'DUPLICATE_ID'
  | 'TOO_LARGE'
  | 'LIMITS_EXCEEDED'
  | 'UNAUTHORIZED_DEVICE'
  | 'NOT_PENDING'
  | 'NOT_APPROVED'
  | 'WRONG_DIRECTION'
  | 'EXPIRED'
  | 'REPLAY'
  | 'HASH_MISMATCH'
  | 'BAD_CHUNK'
  | 'CANCELLED';

export class FileTransferError extends Error {
  constructor(
    public code: FileTransferErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'FileTransferError';
  }
}

/** Sender-declared filename must be a bare name, never a path. */
export function sanitizeFilename(name: string): string {
  const base = String(name ?? '').split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, '_').trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'file';
  return cleaned.slice(0, 200);
}

export function isValidSha256Hex(value: string): boolean {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value.toLowerCase());
}

/**
 * The transfer store and state machine. The relay holds the authoritative
 * instance; the desktop mirrors statuses from relay events.
 */
export class FileTransferManager {
  readonly limits: FileTransferLimits;
  private sessions = new Map<string, FileTransferRequest>();
  /** Incremental SHA-256 for APPROVED/TRANSFERRING sessions (relay-side). */
  private hashes = new Map<string, ReturnType<typeof createHash>>();
  private readonly events?: FileTransferEvents;
  private readonly audit?: FileTransferAuditLike;
  private readonly now: () => number;

  constructor(opts: FileTransferManagerOptions = {}) {
    this.limits = { ...DEFAULT_FILE_TRANSFER_LIMITS, ...opts.limits };
    this.events = opts.events;
    this.audit = opts.audit;
    this.now = opts.now ?? Date.now;
  }

  /**
   * Desktop requests a transfer. The phone has NOT consented yet — the session
   * is only REQUESTED and the phone must decide before expiry.
   */
  request(opts: {
    fromDeviceId: string;
    toDeviceId: string;
    filename: string;
    size: number;
    sha256: string;
    isDeviceEnrolled: (deviceId: string) => boolean;
    transferId?: string;
  }): FileTransferRequest {
    if (!opts.isDeviceEnrolled(opts.fromDeviceId)) {
      throw new FileTransferError('UNAUTHORIZED_DEVICE', 'Sending device is not enrolled on this relay.');
    }
    if (!opts.isDeviceEnrolled(opts.toDeviceId)) {
      throw new FileTransferError('UNAUTHORIZED_DEVICE', 'Receiving device is not enrolled on this relay.');
    }
    if (opts.fromDeviceId === opts.toDeviceId) {
      throw new FileTransferError('WRONG_DIRECTION', 'Source and destination devices must differ.');
    }
    if (!Number.isFinite(opts.size) || opts.size <= 0) {
      throw new FileTransferError('TOO_LARGE', 'Invalid file size.');
    }
    if (opts.size > this.limits.maxFileSizeBytes) {
      throw new FileTransferError('TOO_LARGE', `File exceeds the ${Math.floor(this.limits.maxFileSizeBytes / (1024 * 1024))} MB transfer limit.`);
    }
    if (!isValidSha256Hex(opts.sha256)) {
      throw new FileTransferError('HASH_MISMATCH', 'A valid SHA-256 digest is required before any transfer.');
    }
    this.expireStale();
    const active = Array.from(this.sessions.values()).filter(
      (s) => s.status === 'REQUESTED' || s.status === 'APPROVED' || s.status === 'TRANSFERRING'
    );
    if (active.length >= this.limits.maxConcurrentActive) {
      throw new FileTransferError('LIMITS_EXCEEDED', 'Too many transfers are already in progress.');
    }
    const transferId = opts.transferId ?? `tr_${Date.now().toString(36)}_${randomBytes(5).toString('hex')}`;
    if (this.sessions.has(transferId)) {
      throw new FileTransferError('DUPLICATE_ID', 'A transfer with this ID already exists.');
    }
    const session: FileTransferRequest = {
      transferId,
      fromDeviceId: opts.fromDeviceId,
      toDeviceId: opts.toDeviceId,
      filename: sanitizeFilename(opts.filename),
      size: opts.size,
      sha256: opts.sha256.toLowerCase(),
      createdAt: new Date(this.now()).toISOString(),
      expiresAt: new Date(this.now() + this.limits.requestTtlMs).toISOString(),
      status: 'REQUESTED',
      bytesReceived: 0,
    };
    this.sessions.set(transferId, session);
    this.events?.onEvent?.({ kind: 'REQUESTED', transfer: session });
    this.audit?.record({
      action: 'TRANSFER_REQUESTED',
      device: opts.fromDeviceId,
      arguments: { transferId, filename: session.filename, size: session.size, to: opts.toDeviceId },
      result: 'SUCCESS',
    });
    return session;
  }

  /** Phone accepts or rejects. Single decision; replays are refused. */
  decide(transferId: string, byDeviceId: string, decision: 'APPROVE' | 'REJECT'): FileTransferRequest {
    const s = this.getOrThrow(transferId);
    if (s.toDeviceId !== byDeviceId) {
      throw new FileTransferError('UNAUTHORIZED_DEVICE', 'Only the receiving device can decide this transfer.');
    }
    this.expireOne(s);
    if (s.status !== 'REQUESTED') {
      throw new FileTransferError(s.status === 'EXPIRED' ? 'EXPIRED' : 'NOT_PENDING', `Transfer is ${s.status}; decision refused.`);
    }
    s.status = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    s.reason = decision === 'REJECT' ? 'Declined on the receiving device.' : undefined;
    if (s.status === 'APPROVED') {
      s.expiresAt = new Date(this.now() + this.limits.transferTtlMs).toISOString();
      this.hashes.set(transferId, createHash('sha256'));
    }
    this.events?.onEvent?.({ kind: s.status === 'APPROVED' ? 'APPROVED' : 'REJECTED', transfer: { ...s } });
    this.audit?.record({
      action: decision === 'APPROVE' ? 'TRANSFER_APPROVED' : 'TRANSFER_REJECTED',
      device: byDeviceId,
      arguments: { transferId, filename: s.filename, size: s.size },
      result: decision === 'APPROVE' ? 'SUCCESS' : 'REJECTED',
    });
    return { ...s };
  }

  /** Desktop cancels its own transfer before completion. */
  cancel(transferId: string, byDeviceId: string): FileTransferRequest {
    const s = this.getOrThrow(transferId);
    if (s.fromDeviceId !== byDeviceId) {
      throw new FileTransferError('UNAUTHORIZED_DEVICE', 'Only the sending device can cancel this transfer.');
    }
    if (s.status === 'COMPLETED' || s.status === 'FAILED' || s.status === 'CANCELLED') {
      throw new FileTransferError('NOT_PENDING', `Transfer is already ${s.status}.`);
    }
    s.status = 'CANCELLED';
    s.reason = 'Cancelled by the sender.';
    this.hashes.delete(transferId);
    this.events?.onEvent?.({ kind: 'CANCELLED', transfer: { ...s } });
    this.audit?.record({ action: 'TRANSFER_CANCELLED', device: byDeviceId, arguments: { transferId }, result: 'SUCCESS' });
    return { ...s };
  }

  /** Marks the first chunk boundary (status bookkeeping only). */
  beginChunks(transferId: string, byDeviceId: string): void {
    const s = this.getOrThrow(transferId);
    if (s.fromDeviceId !== byDeviceId) throw new FileTransferError('UNAUTHORIZED_DEVICE', 'Wrong sender for this transfer.');
    this.expireOne(s);
    if (s.status === 'APPROVED') {
      s.status = 'TRANSFERRING';
      this.events?.onEvent?.({ kind: 'STARTED', transfer: { ...s } });
    }
    if (s.status !== 'TRANSFERRING') throw new FileTransferError('NOT_APPROVED', `Transfer is ${s.status}; chunks refused.`);
  }

  /**
   * Relay-side chunk intake: updates the incremental hash and byte counter,
   * enforces the declared size, and returns true while the transfer should
   * continue. Data itself is streamed onward by the relay — never stored.
   */
  acceptChunk(transferId: string, byDeviceId: string, dataB64: string): { done: boolean } {
    const s = this.getOrThrow(transferId);
    if (s.fromDeviceId !== byDeviceId) throw new FileTransferError('UNAUTHORIZED_DEVICE', 'Wrong sender for this transfer.');
    this.expireOne(s);
    if (s.status !== 'TRANSFERRING' && s.status !== 'APPROVED') {
      throw new FileTransferError('NOT_APPROVED', `Transfer is ${s.status}; chunks refused.`);
    }
    let buf: Buffer;
    try {
      buf = Buffer.from(dataB64, 'base64');
    } catch {
      throw new FileTransferError('BAD_CHUNK', 'Chunk is not valid base64.');
    }
    if (s.bytesReceived + buf.length > s.size) {
      s.status = 'FAILED';
      s.reason = 'Sender sent more bytes than declared.';
      this.hashes.delete(transferId);
      this.audit?.record({ action: 'TRANSFER_FAILED', device: byDeviceId, arguments: { transferId, reason: 'SIZE_EXCEEDED' }, result: 'FAILED' });
      throw new FileTransferError('BAD_CHUNK', 'Chunk exceeds declared file size.');
    }
    const h = this.hashes.get(transferId);
    if (!h) throw new FileTransferError('NOT_APPROVED', 'No active hash context; transfer state is inconsistent.');
    h.update(buf);
    s.bytesReceived += buf.length;
    return { done: s.bytesReceived >= s.size };
  }

  /**
   * Completes the transfer: verifies the relay-computed digest against the
   * sender's declaration. Only a matching hash yields COMPLETED.
   */
  complete(transferId: string, byDeviceId: string): FileTransferRequest {
    const s = this.getOrThrow(transferId);
    if (s.fromDeviceId !== byDeviceId) throw new FileTransferError('UNAUTHORIZED_DEVICE', 'Wrong sender for this transfer.');
    this.expireOne(s);
    if (s.status !== 'TRANSFERRING' && s.status !== 'APPROVED') {
      throw new FileTransferError('NOT_APPROVED', `Transfer is ${s.status}; completion refused.`);
    }
    const h = this.hashes.get(transferId);
    if (!h) throw new FileTransferError('NOT_APPROVED', 'No active hash context.');
    if (s.bytesReceived !== s.size) {
      s.status = 'FAILED';
      s.reason = `Received ${s.bytesReceived} of ${s.size} bytes.`;
      this.audit?.record({ action: 'TRANSFER_FAILED', device: byDeviceId, arguments: { transferId, reason: 'INCOMPLETE' }, result: 'FAILED' });
      throw new FileTransferError('HASH_MISMATCH', s.reason);
    }
    const actual = h.digest('hex');
    this.hashes.delete(transferId);
    if (actual !== s.sha256) {
      s.status = 'FAILED';
      s.reason = 'Checksum verification failed; the receiver must discard the data.';
      this.audit?.record({ action: 'TRANSFER_FAILED', device: byDeviceId, arguments: { transferId, reason: 'INTEGRITY' }, result: 'FAILED' });
      throw new FileTransferError('HASH_MISMATCH', s.reason);
    }
    s.status = 'COMPLETED';
    this.events?.onEvent?.({ kind: 'COMPLETED', transfer: { ...s } });
    this.audit?.record({ action: 'TRANSFER_COMPLETED', device: byDeviceId, arguments: { transferId, filename: s.filename, size: s.size }, result: 'SUCCESS' });
    return { ...s };
  }

  get(transferId: string): FileTransferRequest | undefined {
    const s = this.sessions.get(transferId);
    if (!s) return undefined;
    this.expireOne(s);
    return { ...s };
  }

  listFor(deviceId: string): FileTransferRequest[] {
    this.expireStale();
    return Array.from(this.sessions.values())
      .filter((s) => s.fromDeviceId === deviceId || s.toDeviceId === deviceId)
      .map((s) => ({ ...s }));
  }

  private getOrThrow(transferId: string): FileTransferRequest {
    const s = this.sessions.get(transferId);
    if (!s) throw new FileTransferError('NOT_FOUND', 'Unknown or already-forgotten transfer.');
    return s;
  }

  private expireOne(s: FileTransferRequest): void {
    if (
      (s.status === 'REQUESTED' || s.status === 'APPROVED' || s.status === 'TRANSFERRING') &&
      new Date(s.expiresAt).getTime() <= this.now()
    ) {
      s.status = 'EXPIRED';
      s.reason = 'The transfer window elapsed.';
      this.hashes.delete(s.transferId);
      this.events?.onEvent?.({ kind: 'EXPIRED', transfer: { ...s } });
      this.audit?.record({ action: 'TRANSFER_EXPIRED', device: s.fromDeviceId, arguments: { transferId: s.transferId }, result: 'FAILED' });
    }
  }

  private expireStale(): void {
    for (const s of Array.from(this.sessions.values())) this.expireOne(s);
  }
}
