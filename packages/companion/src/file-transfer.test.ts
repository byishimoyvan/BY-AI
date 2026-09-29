import { describe, expect, it } from 'vitest';
import { createHash } from 'crypto';
import {
  FileTransferError,
  FileTransferLimits,
  FileTransferManager,
  isValidSha256Hex,
  sanitizeFilename,
} from './file-transfer';

const DESKTOP = 'desktop-1';
const PHONE = 'phone-1';
const PHONE2 = 'phone-2';

function sha256Of(data: string): string {
  return createHash('sha256').update(data, 'utf8').digest('hex');
}

function makeManager(opts: { limits?: Partial<FileTransferLimits>; now?: () => number } = {}) {
  return new FileTransferManager({
    limits: opts.limits,
    now: opts.now,
    audit: { record: () => undefined },
  });
}

function offer(m: FileTransferManager, data = 'hello world', overrides: Partial<Parameters<FileTransferManager['request']>[0]> = {}) {
  return m.request({
    fromDeviceId: DESKTOP,
    toDeviceId: PHONE,
    filename: 'notes.txt',
    size: Buffer.byteLength(data),
    sha256: sha256Of(data),
    isDeviceEnrolled: (id) => id === DESKTOP || id === PHONE || id === PHONE2,
    ...overrides,
  });
}

function pushAll(m: FileTransferManager, transferId: string, data: string): void {
  m.beginChunks(transferId, DESKTOP);
  m.acceptChunk(transferId, DESKTOP, Buffer.from(data, 'utf8').toString('base64'));
}

describe('sanitizeFilename', () => {
  it('strips paths and dangerous characters', () => {
    expect(sanitizeFilename('C:\\Users\\x\\evil\\../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('..\\..\\secret.txt')).toBe('secret.txt');
    expect(sanitizeFilename('bad<name>:*.txt')).toBe('bad_name___.txt');
    expect(sanitizeFilename('')).toBe('file');
    expect(sanitizeFilename('..')).toBe('file');
  });
});

describe('isValidSha256Hex', () => {
  it('accepts 64-hex digests in either case (manager normalizes to lowercase)', () => {
    expect(isValidSha256Hex(sha256Of('x'))).toBe(true);
    expect(isValidSha256Hex(sha256Of('x').toUpperCase())).toBe(true);
    expect(isValidSha256Hex('deadbeef')).toBe(false);
    expect(isValidSha256Hex('')).toBe(false);
  });
});

describe('FileTransferManager', () => {
  it('creates a REQUESTED session with expiry; nothing moves before consent', () => {
    const m = makeManager();
    const s = offer(m);
    expect(s.status).toBe('REQUESTED');
    expect(s.transferId).toMatch(/^tr_/);
    expect(new Date(s.expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect(m.get(s.transferId)?.bytesReceived).toBe(0);
    expect(() => pushAll(m, s.transferId, 'any bytes')).toThrow(FileTransferError);
  });

  it('phone decision approves and enables transfer; completes only with matching hash', () => {
    const m = makeManager();
    const data = 'file-bytes-123';
    const s = offer(m, data);
    m.decide(s.transferId, PHONE, 'APPROVE');
    expect(m.get(s.transferId)?.status).toBe('APPROVED');
    pushAll(m, s.transferId, data);
    expect(m.get(s.transferId)?.status).toBe('TRANSFERRING');
    const done = m.complete(s.transferId, DESKTOP);
    expect(done.status).toBe('COMPLETED');
  });

  it('rejects the decision from a device that is not the receiver', () => {
    const m = makeManager();
    const s = offer(m);
    expect(() => m.decide(s.transferId, PHONE2, 'APPROVE')).toThrow(FileTransferError);
    expect(m.get(s.transferId)?.status).toBe('REQUESTED');
  });

  it('rejecting keeps the transfer REJECTED and no chunks are accepted', () => {
    const m = makeManager();
    const s = offer(m);
    m.decide(s.transferId, PHONE, 'REJECT');
    expect(m.get(s.transferId)?.status).toBe('REJECTED');
    expect(() => m.beginChunks(s.transferId, DESKTOP)).toThrow(FileTransferError);
  });

  it('refuses replayed decisions (double APPROVE)', () => {
    const m = makeManager();
    const s = offer(m);
    m.decide(s.transferId, PHONE, 'APPROVE');
    expect(() => m.decide(s.transferId, PHONE, 'APPROVE')).toThrow(/APPROVED/);
    expect(() => m.decide(s.transferId, PHONE, 'REJECT')).toThrow(/APPROVED/);
  });

  it('fails the transfer when the digest does not match (integrity)', () => {
    const m = makeManager();
    const s = offer(m, 'the real file');
    m.decide(s.transferId, PHONE, 'APPROVE');
    // Same length as declared, different content — pure integrity failure.
    pushAll(m, s.transferId, 'the real filX');
    expect(() => m.complete(s.transferId, DESKTOP)).toThrow(/Checksum/);
    expect(m.get(s.transferId)?.status).toBe('FAILED');
  });

  it('fails when the sender sends more bytes than declared', () => {
    const m = makeManager();
    const s = offer(m, '12345');
    m.decide(s.transferId, PHONE, 'APPROVE');
    m.beginChunks(s.transferId, DESKTOP);
    expect(() => m.acceptChunk(s.transferId, DESKTOP, Buffer.from('1234567890', 'utf8').toString('base64'))).toThrow(/declared/);
    expect(m.get(s.transferId)?.status).toBe('FAILED');
  });

  it('enforces the size limit at request time', () => {
    const m = makeManager({ limits: { maxFileSizeBytes: 10 } });
    expect(() => offer(m, '0123456789A')).toThrow(/limit/);
  });

  it('rejects invalid sizes and bad digests', () => {
    const m = makeManager();
    expect(() => offer(m, 'x', { size: 0 })).toThrow(FileTransferError);
    expect(() => offer(m, 'x', { size: -5 })).toThrow(FileTransferError);
    expect(() => offer(m, 'x', { sha256: 'nothex' })).toThrow(/SHA-256/);
  });

  it('blocks unenrolled devices on both sides and self-transfers', () => {
    const m = makeManager();
    expect(() =>
      offer(m, 'x', { fromDeviceId: 'stranger', isDeviceEnrolled: (id) => id !== 'stranger' })
    ).toThrow(/enrolled/);
    expect(() => offer(m, 'x', { toDeviceId: 'stranger-2', isDeviceEnrolled: (id) => id !== 'stranger-2' })).toThrow(/enrolled/);
    expect(() => offer(m, 'x', { toDeviceId: DESKTOP })).toThrow(/differ/);
  });

  it('enforces the concurrent-transfer limit', () => {
    const m = makeManager({ limits: { maxConcurrentActive: 1 } });
    offer(m);
    expect(() => offer(m, 'second')).toThrow(/Too many/);
  });

  it('expires unanswered requests and refuses late decisions', () => {
    let nowMs = 1_000_000;
    const m = makeManager({ now: () => nowMs });
    const s = offer(m);
    nowMs += 3 * 60_000; // past the 2-minute request TTL
    expect(m.get(s.transferId)?.status).toBe('EXPIRED');
    expect(() => m.decide(s.transferId, PHONE, 'APPROVE')).toThrow(/EXPIRED|EXPIRES|expired/i);
  });

  it('expires approved-but-stalled transfers (transfer TTL)', () => {
    let nowMs = 1_000_000;
    const m = makeManager({ now: () => nowMs });
    const s = offer(m);
    m.decide(s.transferId, PHONE, 'APPROVE');
    nowMs += 6 * 60_000; // past the 5-minute transfer TTL
    expect(m.get(s.transferId)?.status).toBe('EXPIRED');
  });

  it('sender can cancel; completion and double-cancel are refused', () => {
    const m = makeManager();
    const s = offer(m);
    m.decide(s.transferId, PHONE, 'APPROVE');
    const cancelled = m.cancel(s.transferId, DESKTOP);
    expect(cancelled.status).toBe('CANCELLED');
    expect(() => m.complete(s.transferId, DESKTOP)).toThrow(/CANCELLED/);
    expect(() => m.cancel(s.transferId, DESKTOP)).toThrow(/already/);
  });

  it('only the sender can cancel', () => {
    const m = makeManager();
    const s = offer(m);
    expect(() => m.cancel(s.transferId, PHONE)).toThrow(/sending/);
  });

  it('unknown transfer ids are NOT_FOUND (no replay of forgotten ids)', () => {
    const m = makeManager();
    expect(() => m.decide('tr_missing', PHONE, 'APPROVE')).toThrow(/Unknown/);
    expect(m.get('tr_missing')).toBeUndefined();
  });

  it('duplicate explicit transfer ids are rejected', () => {
    const m = makeManager();
    offer(m, 'a', { transferId: 'tr_fixed' });
    expect(() => offer(m, 'b', { transferId: 'tr_fixed' })).toThrow(/already exists/);
  });

  it('lists transfers scoped to a device only', () => {
    const m = makeManager();
    offer(m, 'a');
    offer(m, 'b', { toDeviceId: PHONE2 });
    const forPhone = m.listFor(PHONE);
    expect(forPhone).toHaveLength(1);
    expect(forPhone[0].toDeviceId).toBe(PHONE);
    expect(m.listFor(PHONE2)).toHaveLength(1);
  });
});
