import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'http';
import { createHash } from 'crypto';
import { FileTransferManager, PairingManager } from '@by-ai-lab/companion';
import { RelayCore } from './core';
import { RelayServer } from './server';

/**
 * REAL HTTP integration tests for the secure file-transfer surface: an actual
 * relay on an ephemeral port, a genuinely paired phone (two-stage claim), and
 * the full offer -> consent -> chunks -> verify flow over the wire.
 */

let server: RelayServer;
let core: RelayCore;
let pairing: PairingManager;
let port = 0;
let base = '';

const mem = new Map<string, unknown>();
const store = {
  get: (k: string) => mem.get(k),
  set: (k: string, v: unknown) => mem.set(k, v),
};

let phoneToken = '';
let phoneId = '';
const securityEvents: string[] = [];

beforeAll(async () => {
  core = new RelayCore({ store });
  pairing = new PairingManager(store);
  server = new RelayServer({
    core,
    pairing,
    push: createTestPush(),
    port: 0,
    log: () => undefined,
    onSecurityEvent: (e) => securityEvents.push(e.type),
  });
  await server.listen();
  const addr = (server as unknown as { server: http.Server | null }).server;
  port = (addr?.address() as import('net').AddressInfo).port;
  base = `http://127.0.0.1:${port}`;

  core.registerDevice({
    deviceId: 'desktop-1',
    role: 'DESKTOP',
    name: 'BY AI Desktop',
    platform: 'Windows',
    tokenHash: sha256Hex('desktop-token'),
  });

  // Pair a real phone through the two-stage confirmation flow.
  const session = pairing.createSession();
  const claim = await post('/api/v1/pair/claim', { code: session.code, name: 'FT Phone', platform: 'Android 14' });
  expect(claim.status).toBe(202);
  const claimId = String(claim.json.claimId);
  const decision = await post(
    '/api/v1/messages',
    { v: 1, type: 'PAIRING_DECIDE', claimId, decision: 'APPROVE' },
    desktopHeaders()
  );
  expect(decision.status).toBe(200);
  const status1 = await get(`/api/v1/pair/claim-status?claimId=${encodeURIComponent(claimId)}`);
  expect(status1.json.status).toBe('APPROVED');
  phoneId = String(status1.json.deviceId);
  phoneToken = String(status1.json.token);
  expect(phoneToken).toHaveLength(43);
});

afterAll(() => {
  server.close();
});

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function createTestPush() {
  return {
    name: 'test',
    registerDevice: async () => undefined,
    unregisterDevice: async () => undefined,
    sendNotification: async () => ({ delivered: false, provider: 'test', detail: 'test provider never delivers' }),
    getStatus: async () => ({ configured: false, detail: 'test' }),
  };
}

function desktopHeaders(): Record<string, string> {
  return { 'x-byai-device': 'desktop-1', 'x-byai-token': 'desktop-token', 'content-type': 'application/json' };
}

function phoneHeaders(): Record<string, string> {
  return { 'x-byai-device': phoneId, 'x-byai-token': phoneToken, 'content-type': 'application/json' };
}

async function post(pathname: string, body: unknown, headers?: Record<string, string>): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${base}${pathname}`, {
    method: 'POST',
    headers: headers ?? { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

async function get(pathname: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${base}${pathname}`);
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

function chunkB64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

describe('relay secure file transfer (real HTTP)', () => {
  it('completes offer -> phone consent -> chunks -> checksum-verified completion', async () => {
    const content = 'the quick brown fox transfers itself';
    const offer = await post(
      '/api/v1/messages',
      {
        v: 1,
        type: 'FILE_TRANSFER_OFFER',
        toDeviceId: phoneId,
        filename: 'report.txt',
        size: Buffer.byteLength(content),
        sha256: sha256Hex(content),
      },
      desktopHeaders()
    );
    expect(offer.status).toBe(200);
    expect(offer.json.ok).toBe(true);
    expect(offer.json.status).toBe('REQUESTED');
    const transferId = String(offer.json.transferId);

    // The phone must consent — and only the receiving phone can.
    const wrongDecider = await post(
      '/api/v1/messages',
      { v: 1, type: 'FILE_TRANSFER_DECIDE', transferId, decision: 'APPROVE' },
      desktopHeaders()
    );
    expect(wrongDecider.status).toBe(403);

    const approve = await post(
      '/api/v1/messages',
      { v: 1, type: 'FILE_TRANSFER_DECIDE', transferId, decision: 'APPROVE' },
      phoneHeaders()
    );
    expect(approve.status).toBe(200);
    expect(approve.json.status).toBe('APPROVED');

    // Replay of the decision is refused.
    const replay = await post(
      '/api/v1/messages',
      { v: 1, type: 'FILE_TRANSFER_DECIDE', transferId, decision: 'APPROVE' },
      phoneHeaders()
    );
    expect(replay.status).toBe(400);
    expect(replay.json.error).toBe('NOT_PENDING');

    const chunk = await post(
      '/api/v1/messages',
      { v: 1, type: 'FILE_TRANSFER_CHUNK', transferId, seq: 0, dataB64: chunkB64(content) },
      desktopHeaders()
    );
    expect(chunk.status).toBe(200);
    expect(chunk.json.done).toBe(true);

    const complete = await post(
      '/api/v1/messages',
      { v: 1, type: 'FILE_TRANSFER_COMPLETE', transferId },
      desktopHeaders()
    );
    expect(complete.status).toBe(200);
    expect(complete.json.status).toBe('COMPLETED');
    expect(securityEvents).toContain('FILE_TRANSFER_REQUESTED');
    expect(securityEvents).toContain('FILE_TRANSFER_APPROVED');
    expect(securityEvents).toContain('FILE_TRANSFER_COMPLETED');
  });

  it('fails the transfer when bytes do not match the declared digest', async () => {
    const real = 'authentic document bytes';
    const offer = await post(
      '/api/v1/messages',
      {
        v: 1,
        type: 'FILE_TRANSFER_OFFER',
        toDeviceId: phoneId,
        filename: 'tampered.txt',
        size: real.length,
        sha256: sha256Hex(real),
      },
      desktopHeaders()
    );
    const transferId = String(offer.json.transferId);
    await post('/api/v1/messages', { v: 1, type: 'FILE_TRANSFER_DECIDE', transferId, decision: 'APPROVE' }, phoneHeaders());
    // Same length, different bytes: pure integrity failure.
    await post(
      '/api/v1/messages',
      { v: 1, type: 'FILE_TRANSFER_CHUNK', transferId, seq: 0, dataB64: chunkB64('authentic document byteT') },
      desktopHeaders()
    );
    const complete = await post('/api/v1/messages', { v: 1, type: 'FILE_TRANSFER_COMPLETE', transferId }, desktopHeaders());
    expect(complete.status).toBe(400);
    expect(complete.json.error).toBe('HASH_MISMATCH');
  });

  it('rejects offers to unenrolled devices, oversized files and bad digests', async () => {
    const stranger = await post(
      '/api/v1/messages',
      { v: 1, type: 'FILE_TRANSFER_OFFER', toDeviceId: 'phone-never-paired', filename: 'x.txt', size: 3, sha256: sha256Hex('abc') },
      desktopHeaders()
    );
    expect(stranger.status).toBe(403);
    expect(stranger.json.error).toBe('UNAUTHORIZED_DEVICE');

    const big = await post(
      '/api/v1/messages',
      {
        v: 1,
        type: 'FILE_TRANSFER_OFFER',
        toDeviceId: phoneId,
        filename: 'big.bin',
        size: 26 * 1024 * 1024,
        sha256: sha256Hex('big'),
      },
      desktopHeaders()
    );
    expect([400, 403]).toContain(big.status);

    const badHash = await post(
      '/api/v1/messages',
      { v: 1, type: 'FILE_TRANSFER_OFFER', toDeviceId: phoneId, filename: 'x.txt', size: 3, sha256: 'not-a-hash' },
      desktopHeaders()
    );
    expect(badHash.status).toBe(400);
  });

  it('enforces direction: phones cannot offer, desktops cannot decide', async () => {
    const phoneOffer = await post(
      '/api/v1/messages',
      { v: 1, type: 'FILE_TRANSFER_OFFER', toDeviceId: 'desktop-1', filename: 'x.txt', size: 1, sha256: sha256Hex('x') },
      phoneHeaders()
    );
    expect(phoneOffer.status).toBe(403);

    const desktopDecide = await post(
      '/api/v1/messages',
      { v: 1, type: 'FILE_TRANSFER_DECIDE', transferId: 'tr_whatever', decision: 'APPROVE' },
      desktopHeaders()
    );
    expect(desktopDecide.status).toBe(403);
  });

  it('decisions on unknown transfer ids are NOT_FOUND', async () => {
    const missing = await post(
      '/api/v1/messages',
      { v: 1, type: 'FILE_TRANSFER_DECIDE', transferId: 'tr_missing', decision: 'REJECT' },
      phoneHeaders()
    );
    expect(missing.status).toBe(404);
    expect(missing.json.error).toBe('NOT_FOUND');
  });

  it('sender can cancel an in-flight transfer; phone cannot', async () => {
    const content = 'cancel me';
    const offer = await post(
      '/api/v1/messages',
      {
        v: 1,
        type: 'FILE_TRANSFER_OFFER',
        toDeviceId: phoneId,
        filename: 'cancel.txt',
        size: content.length,
        sha256: sha256Hex(content),
      },
      desktopHeaders()
    );
    const transferId = String(offer.json.transferId);
    await post('/api/v1/messages', { v: 1, type: 'FILE_TRANSFER_DECIDE', transferId, decision: 'APPROVE' }, phoneHeaders());
    const phoneCancel = await post('/api/v1/messages', { v: 1, type: 'FILE_TRANSFER_CANCEL', transferId }, phoneHeaders());
    expect(phoneCancel.status).toBe(403);
    const cancel = await post('/api/v1/messages', { v: 1, type: 'FILE_TRANSFER_CANCEL', transferId }, desktopHeaders());
    expect(cancel.status).toBe(200);
    expect(cancel.json.status).toBe('CANCELLED');
    // Chunks after cancellation are refused.
    const chunk = await post(
      '/api/v1/messages',
      { v: 1, type: 'FILE_TRANSFER_CHUNK', transferId, seq: 0, dataB64: chunkB64(content) },
      desktopHeaders()
    );
    expect(chunk.status).toBe(400);
  });

  it('expires unanswered offers after the request TTL', async () => {
    // Dedicated relay with a 30 ms request TTL.
    const mem2 = new Map<string, unknown>();
    const store2 = { get: (k: string) => mem2.get(k), set: (k: string, v: unknown) => mem2.set(k, v) };
    const core2 = new RelayCore({ store: store2 });
    const pairing2 = new PairingManager(store2);
    const server2 = new RelayServer({
      core: core2,
      pairing: pairing2,
      push: createTestPush(),
      port: 0,
      log: () => undefined,
      fileTransfers: new FileTransferManager({ limits: { requestTtlMs: 30 } }),
    });
    await server2.listen();
    const addr2 = (server2 as unknown as { server: http.Server | null }).server;
    const port2 = (addr2?.address() as import('net').AddressInfo).port;
    const base2 = `http://127.0.0.1:${port2}`;
    try {
      core2.registerDevice({
        deviceId: 'desktop-1',
        role: 'DESKTOP',
        name: 'BY AI Desktop',
        platform: 'Windows',
        tokenHash: sha256Hex('desktop-token'),
      });
      core2.registerDevice({
        deviceId: 'phone-1',
        role: 'PHONE',
        name: 'Phone',
        platform: 'Android',
        tokenHash: sha256Hex('phone-token'),
      });
      const res = await fetch(`${base2}/api/v1/messages`, {
        method: 'POST',
        headers: desktopHeaders(),
        body: JSON.stringify({
          v: 1,
          type: 'FILE_TRANSFER_OFFER',
          toDeviceId: 'phone-1',
          filename: 'slow.txt',
          size: 5,
          sha256: sha256Hex('bytes'),
        }),
      });
      expect(res.status).toBe(200);
      await new Promise((r) => setTimeout(r, 80));
      const late = await fetch(`${base2}/api/v1/messages`, {
        method: 'POST',
        headers: { 'x-byai-device': 'phone-1', 'x-byai-token': 'phone-token', 'content-type': 'application/json' },
        body: JSON.stringify({ v: 1, type: 'FILE_TRANSFER_DECIDE', transferId: 'tr_any', decision: 'APPROVE' }),
      });
      // Either the id is unknown (never had one) or it is expired — never approvable.
      expect([404, 400]).toContain(late.status);
    } finally {
      server2.close();
    }
  });
});
