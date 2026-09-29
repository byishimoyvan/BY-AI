import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'http';
import { createHash } from 'crypto';
import {
  PairingManager,
  RelayNotification,
} from '@by-ai-lab/companion';
import { RelayCore } from './core';
import { RelayServer } from './server';

/**
 * REAL HTTP integration tests. No mocks: the suite boots an actual relay on
 * an ephemeral port and speaks the wire protocol to it with fetch().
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

/** The phone token from pairing — in real life it lives only on the phone. */
let phoneToken = '';
let phoneId = '';

beforeAll(async () => {
  core = new RelayCore({ store });
  pairing = new PairingManager(store);
  server = new RelayServer({ core, pairing, push: createTestPush(), port: 0, log: () => undefined });
  await server.listen();
  const addr = (server as unknown as { server: http.Server | null }).server;
  port = (addr?.address() as import('net').AddressInfo).port;
  base = `http://127.0.0.1:${port}`;

  // A paired desktop for the phone to talk to.
  core.registerDevice({
    deviceId: 'desktop-1',
    role: 'DESKTOP',
    name: 'BY AI Desktop',
    platform: 'Windows',
    tokenHash: sha256Hex('desktop-token'),
  });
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

function authHeaders(): Record<string, string> {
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

describe('relay http surface', () => {
  it('reports health and DEVELOPMENT environment', async () => {
    const { status, json } = await get('/api/v1/health');
    expect(status).toBe(200);
    expect(json.environment).toBe('DEVELOPMENT');
    expect(json.protocolVersion).toBe(1);
    expect(json.desktopOnline).toBe(false);
  });

  it('pairs a phone through a real single-use code AND desktop confirmation, storing only the hash', async () => {
    const session = pairing.createSession();
    // Stage 1: the phone claims the code — pending, NOT yet registered.
    const claim = await post('/api/v1/pair/claim', { code: session.code, name: 'Test Phone', platform: 'Android 14' });
    expect(claim.status).toBe(202);
    expect(claim.json.status).toBe('PENDING_DESKTOP_CONFIRMATION');
    const claimId = String(claim.json.claimId);
    expect(claimId).toBeTruthy();
    expect(core.getDevice('phone-anything')).toBeUndefined();

    // The desktop decides (spec: NEW DEVICE REQUEST → APPROVE).
    const decision = await post(
      '/api/v1/messages',
      { v: 1, type: 'PAIRING_DECIDE', claimId, decision: 'APPROVE' },
      { 'x-byai-device': 'desktop-1', 'x-byai-token': 'desktop-token', 'content-type': 'application/json' }
    );
    expect(decision.status).toBe(200);
    expect(decision.json.approved).toBe(true);

    // Stage 2: the phone learns the outcome and receives its token exactly once.
    const status1 = await get(`/api/v1/pair/claim-status?claimId=${encodeURIComponent(claimId)}`);
    expect(status1.status).toBe(200);
    expect(status1.json.status).toBe('APPROVED');
    phoneId = String(status1.json.deviceId);
    phoneToken = String(status1.json.token);
    expect(phoneId).toMatch(/^phone-/);
    expect(phoneToken).toHaveLength(43);
    expect(core.getDevice(phoneId)?.name).toBe('Test Phone');

    // The claim is decided: it cannot be approved again.
    const second = await post(
      '/api/v1/messages',
      { v: 1, type: 'PAIRING_DECIDE', claimId, decision: 'APPROVE' },
      { 'x-byai-device': 'desktop-1', 'x-byai-token': 'desktop-token', 'content-type': 'application/json' }
    );
    expect(second.status).toBe(404);

    // The code is burned: a second claim fails.
    const replay = await post('/api/v1/pair/claim', { code: session.code, name: 'X', platform: 'Y' });
    expect(replay.status).toBe(403);

    // A garbage code fails.
    const garbage = await post('/api/v1/pair/claim', { code: 'ZZZZ-ZZZZ', name: 'X', platform: 'Y' });
    expect(garbage.status).toBe(403);

    // The stored device holds the hash, never the token.
    const stored = core.getDevice(phoneId);
    expect(stored?.tokenHash).toBe(sha256Hex(phoneToken));
    expect(JSON.stringify(stored).includes(phoneToken)).toBe(false);
  });

  it('never registers a phone the desktop rejected', async () => {
    const session = pairing.createSession();
    const claim = await post('/api/v1/pair/claim', { code: session.code, name: 'Rogue Phone', platform: 'Android' });
    expect(claim.status).toBe(202);
    const claimId = String(claim.json.claimId);

    const decision = await post(
      '/api/v1/messages',
      { v: 1, type: 'PAIRING_DECIDE', claimId, decision: 'REJECT' },
      { 'x-byai-device': 'desktop-1', 'x-byai-token': 'desktop-token', 'content-type': 'application/json' }
    );
    expect(decision.status).toBe(200);
    expect(decision.json.approved).toBe(false);

    const status = await get(`/api/v1/pair/claim-status?claimId=${encodeURIComponent(claimId)}`);
    expect(status.json.status).toBe('REJECTED');
    // No device was registered and no token was ever issued.
    expect(status.json.token).toBeUndefined();
    expect(core.listDevices().some((d) => d.name === 'Rogue Phone')).toBe(false);
  });

  it('refuses PAIRING_DECIDE from a phone (desktop only)', async () => {
    const session = pairing.createSession();
    const claim = await post('/api/v1/pair/claim', { code: session.code, name: 'Impostor', platform: 'Android' });
    const claimId = String(claim.json.claimId);
    const decision = await post(
      '/api/v1/messages',
      { v: 1, type: 'PAIRING_DECIDE', claimId, decision: 'APPROVE' },
      authHeaders()
    );
    expect(decision.status).toBe(403);
  });

  it('rejects unauthenticated messages and unknown devices', async () => {
    const noAuth = await post('/api/v1/messages', { v: 1, type: 'PING' });
    expect(noAuth.status).toBe(401);

    const wrongHeaders = { 'x-byai-device': 'phone-attacker', 'x-byai-token': 'guess', 'content-type': 'application/json' };
    const bad = await post('/api/v1/messages', { v: 1, type: 'PING' }, wrongHeaders);
    expect(bad.status).toBe(401);
  });

  it('accepts an authenticated PING and answers PONG', async () => {
    const { status, json } = await post('/api/v1/messages', { v: 1, type: 'PING' }, authHeaders());
    expect(status).toBe(200);
    expect(json.type).toBe('PONG');
  });

  it('rejects protocol-invalid messages', async () => {
    const { status } = await post('/api/v1/messages', { v: 7, type: 'PING' }, authHeaders());
    expect(status).toBe(400);
  });

  it('queues a command when the desktop is offline and reports QUEUED', async () => {
    // The desktop decided a pairing earlier in this suite, which marked it
    // seen/online; this test needs the honest offline path.
    core.markOffline('desktop-1');
    const { status, json } = await post(
      '/api/v1/messages',
      { v: 1, type: 'COMMAND_REQUEST', commandId: 'cmd-1', targetDeviceId: 'desktop-1', command: 'system.info', parameters: {} },
      authHeaders()
    );
    expect(status).toBe(200);
    expect(json.status).toBe('QUEUED');
    expect(core.getCommand('cmd-1')?.status).toBe('QUEUED');
  });

  it('rejects commands for an unpaired target without tracking them', async () => {
    const { json } = await post(
      '/api/v1/messages',
      { v: 1, type: 'COMMAND_REQUEST', commandId: 'cmd-2', targetDeviceId: 'desktop-UNKNOWN', command: 'x', parameters: {} },
      authHeaders()
    );
    expect(json.reason).toBe('TARGET_DEVICE_NOT_PAIRED');
    expect(core.getCommand('cmd-2')).toBeUndefined();
  });

  it('sends notifications to the history and reports them via sync', async () => {
    const notification: RelayNotification = {
      id: 'nt_test1',
      type: 'SECURITY_ALERT',
      severity: 'HIGH',
      title: 'Suspicious Login Activity',
      body: '17 failed login attempts detected.',
      createdAt: new Date().toISOString(),
      deviceName: 'BY AI Desktop',
      sensitive: false,
    };
    core.addNotification(notification);
    const { json } = await post('/api/v1/messages', { v: 1, type: 'SYNC_REQUEST' }, authHeaders());
    expect(json.type).toBe('SYNC_RESPONSE');
    const notifications = json.notifications as RelayNotification[];
    expect(notifications.some((n) => n.id === 'nt_test1' && n.body.includes('17'))).toBe(true);
  });

  it('expires stale commands honestly', () => {
    const command = core.getCommand('cmd-1')!;
    const expired = core.expireStaleCommands(Date.now() + 15 * 60 * 1000);
    expect(expired).toBeGreaterThanOrEqual(1);
    expect(command.status).toBe('EXPIRED');
  });

  it('revokes a device and then rejects its credentials', async () => {
    const { status, json } = await post('/api/v1/messages', { v: 1, type: 'PING' }, authHeaders());
    expect(status).toBe(200);
    core.revokeDevice(phoneId);
    const revoked = await post('/api/v1/messages', { v: 1, type: 'PING' }, authHeaders());
    expect(revoked.status).toBe(401);
    void json;
  });

  it('streams WELCOME over the real SSE endpoint a browser EventSource uses', async () => {
    // Pair a fresh phone (the previous one was revoked), with desktop confirmation.
    const session = pairing.createSession();
    const claim = await post('/api/v1/pair/claim', { code: session.code, name: 'SSE Phone', platform: 'Android' });
    expect(claim.status).toBe(202);
    const approve = await post(
      '/api/v1/messages',
      { v: 1, type: 'PAIRING_DECIDE', claimId: String(claim.json.claimId), decision: 'APPROVE' },
      { 'x-byai-device': 'desktop-1', 'x-byai-token': 'desktop-token', 'content-type': 'application/json' }
    );
    expect(approve.status).toBe(200);
    const outcome = await get(`/api/v1/pair/claim-status?claimId=${encodeURIComponent(String(claim.json.claimId))}`);
    phoneId = String(outcome.json.deviceId);
    phoneToken = String(outcome.json.token);

    // Step 1: mint a single-use ticket with the authenticated POST.
    const ticketRes = await fetch(`${base}/api/v1/stream`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({}),
    });
    expect(ticketRes.status).toBe(200);
    const { ticket } = (await ticketRes.json()) as { ticket: string };
    expect(ticket).toBeTruthy();

    // Step 2: the ticket alone opens the GET SSE stream (EventSource cannot
    // send headers) and the relay answers WELCOME.
    const stream = await fetch(`${base}/api/v1/stream?ticket=${encodeURIComponent(ticket)}`);
    expect(stream.status).toBe(200);
    expect(stream.headers.get('content-type')).toContain('text/event-stream');
    const reader = stream.body!.getReader();
    const { value } = await reader.read();
    const text = new TextDecoder().decode(value);
    expect(text).toContain('data: ');
    const event = JSON.parse(text.split('data: ')[1].trim()) as { type: string; deviceId: string };
    expect(event.type).toBe('WELCOME');
    expect(event.deviceId).toBe(phoneId);
    await reader.cancel();

    // Step 3: the ticket is single-use — replaying it fails.
    const replay = await fetch(`${base}/api/v1/stream?ticket=${encodeURIComponent(ticket)}`);
    expect(replay.status).toBe(403);
  });
});
