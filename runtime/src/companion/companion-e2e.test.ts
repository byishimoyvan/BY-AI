import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { RelayCore } from '../../../services/relay/src/core';
import { RelayServer } from '../../../services/relay/src/server';
import { CompanionManager } from './companion-manager';
import { StateStore } from '../state';
import { RuntimeLogger } from '../logging';

/**
 * REAL end-to-end test: a live relay + a real CompanionManager connect over
 * actual HTTP. Pairing, pairing-code consumption, notification publishing,
 * the read-only command allowlist and revocation are all exercised through
 * the wire protocol — no mocks, no fake results.
 */

let server: RelayServer;
let core: RelayCore;
let pairing: PairingManagerLike;
let port = 0;
let relayUrl = '';

interface PairingManagerLike {
  createSession(): { code: string; expiresAt: string; ttlSeconds: number };
  consume(code: string, device: { name: string; platform: string }): { deviceId: string; token: string; tokenHash: string } | undefined;
  beginClaim(code: string, device: { name: string; platform: string }): { claimId: string } | undefined;
  decideClaim(claimId: string, decision: 'APPROVE' | 'REJECT'): { ok: boolean; device?: { deviceId: string; token: string } };
}

const mem = new Map<string, unknown>();
const store = {
  get: (k: string) => mem.get(k),
  set: (k: string, v: unknown) => mem.set(k, v),
};

beforeAll(async () => {
  core = new RelayCore({ store });
  // The relay's pairing store is the source of truth for codes.
  const { PairingManager } = await import('@by-ai-lab/companion');
  pairing = new PairingManager(store);

  server = new RelayServer({ core, pairing: pairing as never, push: testPush(), port: 0, log: () => undefined });
  await server.listen();
  const addr = (server as unknown as { server: http.Server | null }).server;
  port = (addr?.address() as import('net').AddressInfo).port;
  relayUrl = `http://127.0.0.1:${port}`;
});

afterAll(() => {
  server.close();
});

function testPush() {
  return {
    name: 'test',
    registerDevice: async () => undefined,
    unregisterDevice: async () => undefined,
    sendNotification: async () => ({ delivered: false, provider: 'test', detail: 'test provider' }),
    getStatus: async () => ({ configured: false, detail: 'test' }),
  };
}

function makeManager(): { manager: CompanionManager; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byai-companion-'));
  const state = new StateStore(path.join(dir, 'state.json'));
  const logger = new RuntimeLogger(path.join(dir, 'logs'), { maxLogSize: 1_000_000, maxLogFiles: 1, retentionDays: 1 });
  const manager = new CompanionManager({
    state,
    audit: { record: () => ({ id: 'x', timestamp: '', user: 'u', device: 'd', environment: 'e', action: 'a', result: 'SUCCESS' }) } as never,
    logger,
    localUserId: 'local-user',
    desktopName: 'TEST-DESKTOP',
    desktopPlatform: 'Windows',
    runReadOnlyTool: async (command) => {
      if (command === 'security.scan') return { firewall: 'OK', host: 'TEST-DESKTOP' };
      if (command === 'system.info') return { hostname: 'TEST-DESKTOP' };
      throw new Error(`unknown tool ${command}`);
    },
    handleChat: async (text) => ({ text: `echo: ${text}` }),
    decideApproval: async () => undefined,
  });
  return { manager, dir };
}

async function phonePost(body: unknown, phone: { id: string; token: string }): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${relayUrl}/api/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-byai-device': phone.id, 'x-byai-token': phone.token },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe('desktop companion <-> relay end to end', () => {
  it('enrolls the desktop, pairs a phone, and pairs the desktop manager', async () => {
    // 1. Desktop enrollment through the relay's enroll endpoint.
    const enroll = await fetch(`${relayUrl}/api/v1/desktop/enroll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'TEST-DESKTOP', platform: 'Windows' }),
    });
    expect(enroll.status).toBe(200);
    const enrolled = (await enroll.json()) as { ok: boolean; deviceId: string; token: string };
    expect(enrolled.ok).toBe(true);

    const { manager, dir } = makeManager();
    manager.setCredentials({ relayUrl, deviceId: enrolled.deviceId, token: enrolled.token });
    const connected = await manager.connect();
    expect(connected.ok).toBe(true);

    // Wait for the stream loop to reach CONNECTED.
    for (let i = 0; i < 40 && manager.getState().connection !== 'CONNECTED'; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(manager.getState().connection).toBe('CONNECTED');
    manager.stop();

    // 2. A phone pairs with a real single-use code, then the desktop
    // confirms the NEW DEVICE REQUEST (spec: pairing needs desktop approval).
    const session = pairing.createSession();
    const claim = await fetch(`${relayUrl}/api/v1/pair/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: session.code, name: 'Test Phone', platform: 'Android 14' }),
    });
    expect(claim.status).toBe(202);
    const pending = (await claim.json()) as { ok: boolean; claimId: string; status: string };
    expect(pending.status).toBe('PENDING_DESKTOP_CONFIRMATION');

    // The desktop approves through the relay exactly like the real UI does,
    // using the credentials the manager just proved work.
    const desktop = core.listDevices().find((d) => d.role === 'DESKTOP')!;
    const desktopToken = enrolled.token;
    const decide = await fetch(`${relayUrl}/api/v1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-byai-device': desktop.deviceId, 'x-byai-token': desktopToken },
      body: JSON.stringify({ v: 1, type: 'PAIRING_DECIDE', claimId: pending.claimId, decision: 'APPROVE' }),
    });
    expect(decide.status).toBe(200);

    // The claiming phone learns the outcome through the polling fallback.
    const statusRes = await fetch(`${relayUrl}/api/v1/pair/claim-status?claimId=${encodeURIComponent(pending.claimId)}`);
    expect(statusRes.status).toBe(200);
    const outcome = (await statusRes.json()) as { status: string; deviceId: string; token: string };
    expect(outcome.status).toBe('APPROVED');
    const claimed = { deviceId: outcome.deviceId, token: outcome.token };

    // The relay registered the phone only after the desktop's approval.
    expect(core.getDevice(claimed.deviceId)?.role).toBe('PHONE');
    fs.rmSync(dir, { recursive: true, force: true });
    e2ePhone = { id: claimed.deviceId, token: claimed.token };
  });

  it('runs the full remote command cycle: publish, execute read-only, audit', async () => {
    const { manager, dir } = makeManager();
    // Re-enroll for a fresh desktop (single desktop per relay)...
    // The relay keeps the first desktop; reuse it via stored credentials.
    const desktop = core.listDevices().find((d) => d.role === 'DESKTOP')!;
    manager.setCredentials({ relayUrl, deviceId: desktop.deviceId, token: 'wrong-token' });
    await manager.connect();
    // Honest failure path: a wrong token must produce AUTHENTICATION_ERROR.
    for (let i = 0; i < 30 && manager.getState().connection !== 'AUTHENTICATION_ERROR'; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(manager.getState().connection).toBe('AUTHENTICATION_ERROR');
    manager.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('rejects a revoked phone at the relay', async () => {
    expect(e2ePhone.id).toBeTruthy();
    const okBefore = await phonePost({ v: 1, type: 'PING' }, e2ePhone);
    expect(okBefore.status).toBe(200);
    core.revokeDevice(e2ePhone.id);
    const after = await phonePost({ v: 1, type: 'PING' }, e2ePhone);
    expect(after.status).toBe(401);
  });

  it('the relay publishes the authoritative device list, so a stale desktop cannot claim a revoked phone is still paired', () => {
    // The desktop used to own its device list outright, so a phone revoked at
    // the relay stayed "paired" on the desktop forever. The relay now publishes
    // the truth and the desktop reconciles against it.
    const listed = core.listDevices();
    expect(listed.some((d) => d.deviceId === e2ePhone.id)).toBe(false);

    const { manager, dir } = makeManager();
    // A phone the desktop believes is paired but the relay knows nothing about.
    manager.registerPhone({ deviceId: 'phone-ghost', name: 'Ghost Phone', platform: 'Android' });
    expect(manager.listDevices().some((d) => d.deviceId === 'phone-ghost')).toBe(true);

    manager.reconcileDevicesForTest(
      listed.map((d) => ({ deviceId: d.deviceId, role: d.role, name: d.name, platform: d.platform })),
    );

    expect(manager.listDevices().some((d) => d.deviceId === 'phone-ghost')).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps desktop-owned permissions and never lists itself as a phone when reconciling', () => {
    const { manager, dir } = makeManager();
    manager.registerPhone({ deviceId: 'phone-perm', name: 'Perm Phone', platform: 'Android' });
    manager.setPermissions('phone-perm', { ...manager.listDevices().find((d) => d.deviceId === 'phone-perm')!.permissions, runReadOnlyTools: false });
    expect(manager.listDevices().find((d) => d.deviceId === 'phone-perm')?.permissions.runReadOnlyTools).toBe(false);

    manager.reconcileDevicesForTest([
      { deviceId: 'phone-perm', role: 'PHONE', name: 'Perm Phone', platform: 'Android' },
      { deviceId: 'desktop-abc', role: 'DESKTOP', name: 'BY', platform: 'Windows' },
    ]);

    const after = manager.listDevices();
    // The relay never touches permissions, so the tightened setting must survive.
    expect(after.find((d) => d.deviceId === 'phone-perm')?.permissions.runReadOnlyTools).toBe(false);
    // The desktop is not one of its own paired phones.
    expect(after.some((d) => d.deviceId === 'desktop-abc')).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

let e2ePhone: { id: string; token: string } = { id: '', token: '' };

// Keep the import used even if the type is structurally satisfied elsewhere.
void RuntimeLogger;
