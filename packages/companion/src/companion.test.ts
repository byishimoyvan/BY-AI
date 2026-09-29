import { describe, expect, it, beforeEach } from 'vitest';
import { MemoryApprovalService } from '@by-ai-lab/security';
import {
  DEFAULT_NOTIFICATION_POLICY,
  NotificationCenter,
  PairingManager,
  PROTOCOL_VERSION,
  RelayNotification,
  shouldPush,
  validateClientMessage,
  inQuietHours,
  createPushProvider,
} from './index';

describe('protocol validation', () => {
  it('accepts a valid phone HELLO', () => {
    const result = validateClientMessage({
      v: 1,
      type: 'HELLO',
      deviceId: 'phone-x',
      role: 'PHONE',
      name: 'My Phone',
      platform: 'Android',
      token: 'tok',
    });
    expect('message' in result && result.message.type).toBe('HELLO');
  });

  it('rejects wrong protocol version and unknown types', () => {
    expect(validateClientMessage({ v: 99, type: 'HELLO', deviceId: 'd', role: 'PHONE', name: 'n', platform: 'p', token: 't' })).toHaveProperty('error');
    expect(validateClientMessage({ v: 1, type: 'JAILBREAK' })).toHaveProperty('error');
    expect(validateClientMessage('not an object')).toHaveProperty('error');
  });

  it('rejects oversized chat text and empty acks', () => {
    const big = { v: 1, type: 'CHAT_MESSAGE', messageId: 'm1', text: 'x'.repeat(9_000) };
    expect(validateClientMessage(big)).toHaveProperty('error');
    expect(validateClientMessage({ v: 1, type: 'NOTIFICATIONS_ACK', ids: [] })).toHaveProperty('error');
  });
});

describe('pairing manager', () => {
  it('creates display codes in ABCD-1234 form', () => {
    const mem = new Map<string, unknown>();
    const pm = new PairingManager({ get: (k) => mem.get(k), set: (k, v) => mem.set(k, v) });
    const session = pm.createSession();
    expect(session.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(session.ttlSeconds).toBeGreaterThan(0);
  });

  it('is single-use, expiring, and case-insensitive on dashes/spaces', () => {
    const mem = new Map<string, unknown>();
    const pm = new PairingManager({ get: (k) => mem.get(k), set: (k, v) => mem.set(k, v) });
    const { code } = pm.createSession();
    const first = pm.consume(code.toLowerCase().replace('-', ' '), { name: 'Phone', platform: 'Android' });
    expect(first).toBeDefined();
    expect(first!.token).toHaveLength(43); // 32 bytes base64url
    expect(pm.consume(code, { name: 'Phone', platform: 'Android' })).toBeUndefined();
  });

  it('rejects expired codes and never reuses persisted sessions', async () => {
    const mem = new Map<string, unknown>();
    const pm = new PairingManager(
      { get: (k) => mem.get(k), set: (k, v) => mem.set(k, v) },
      { ttlMs: 1 }
    );
    const { code } = pm.createSession();
    await await_promise(50);
    expect(pm.consume(code, { name: 'P', platform: 'Android' })).toBeUndefined();

    // A second manager from the same persisted state keeps single-use.
    const mem2 = new Map<string, unknown>(mem);
    const pm2 = new PairingManager({ get: (k) => mem2.get(k), set: (k, v) => mem2.set(k, v) });
    expect(pm2.consume(code, { name: 'P', platform: 'Android' })).toBeUndefined();
  });

  it('verifies tokens timing-safely and rejects wrong ones', () => {
    const mem = new Map<string, unknown>();
    const pm = new PairingManager({ get: (k) => mem.get(k), set: (k, v) => mem.set(k, v) });
    const { code } = pm.createSession();
    const consumed = pm.consume(code, { name: 'P', platform: 'Android' })!;
    expect(pm.verifyToken(consumed.tokenHash, consumed.token)).toBe(true);
    expect(pm.verifyToken(consumed.tokenHash, 'wrong-token')).toBe(false);
  });
});

describe('notification policy', () => {
  const base = {
    deviceName: 'BY AI Desktop',
    sensitive: false,
  };

  it('pushes HIGH security alerts by default, not MEDIUM', () => {
    const high: RelayNotification = {
      ...base,
      id: 'n1',
      type: 'SECURITY_ALERT',
      severity: 'HIGH',
      title: 'Suspicious Login Activity',
      body: '17 failed login attempts detected.',
      createdAt: new Date().toISOString(),
    };
    expect(shouldPush(high, DEFAULT_NOTIFICATION_POLICY).push).toBe(true);
    expect(shouldPush({ ...high, severity: 'MEDIUM' }, DEFAULT_NOTIFICATION_POLICY).push).toBe(false);
  });

  it('never pushes harmless event types even at CRITICAL', () => {
    const n: RelayNotification = {
      ...base,
      id: 'n2',
      type: 'UPDATE_AVAILABLE',
      severity: 'CRITICAL',
      title: 'Update',
      body: 'A new version is available.',
      createdAt: new Date().toISOString(),
    };
    expect(shouldPush(n, DEFAULT_NOTIFICATION_POLICY).push).toBe(false);
  });

  it('respects quiet hours with explicit CRITICAL bypass', () => {
    const policy = {
      ...DEFAULT_NOTIFICATION_POLICY,
      quietHours: { startMinuteOfDay: 0, endMinuteOfDay: 24 * 60 },
    };
    const day = new Date('2026-06-01T12:00:00Z');
    const high: RelayNotification = {
      ...base,
      id: 'n3',
      type: 'SECURITY_ALERT',
      severity: 'HIGH',
      title: 't',
      body: 'b',
      createdAt: day.toISOString(),
    };
    expect(shouldPush(high, policy, day.getTime()).push).toBe(false);
    expect(
      shouldPush({ ...high, severity: 'CRITICAL' }, policy, day.getTime()).push
    ).toBe(true);
    expect(
      shouldPush({ ...high, type: 'APPROVAL_REQUIRED' }, policy, day.getTime()).push
    ).toBe(true);
  });

  it('inQuietHours wraps midnight', () => {
    const policy = { ...DEFAULT_NOTIFICATION_POLICY, quietHours: { startMinuteOfDay: 22 * 60, endMinuteOfDay: 6 * 60 } };
    expect(inQuietHours(new Date('2026-06-01T23:00:00Z').toISOString(), policy)).toBe(true);
    expect(inQuietHours(new Date('2026-06-01T03:00:00Z').toISOString(), policy)).toBe(true);
    expect(inQuietHours(new Date('2026-06-01T12:00:00Z').toISOString(), policy)).toBe(false);
  });
});

describe('notification center grouping and retention', () => {
  let mem: Map<string, unknown>;
  beforeEach(() => {
    mem = new Map();
  });

  it('groups repeated events into one notification with a real count', () => {
    const center = new NotificationCenter(mapStore(mem), DEFAULT_NOTIFICATION_POLICY);
    const first = center.add({
      type: 'SECURITY_ALERT',
      severity: 'HIGH',
      title: 'Suspicious Login Activity',
      body: '3 failed attempts.',
      deviceName: 'BY AI Desktop',
      sensitive: false,
    });
    const second = center.add({
      type: 'SECURITY_ALERT',
      severity: 'HIGH',
      title: 'Suspicious Login Activity',
      body: '17 failed attempts.',
      deviceName: 'BY AI Desktop',
      sensitive: false,
    });
    expect(second.grouped).toBe(true);
    expect(second.notification.id).toBe(first.notification.id);
    expect(second.notification.groupCount).toBe(2);
    expect(second.notification.body).toContain('17');
    expect(center.list()).toHaveLength(1);
  });

  it('does not group across the configured window', () => {
    const policy = { ...DEFAULT_NOTIFICATION_POLICY, groupWindowMs: 1 };
    const center = new NotificationCenter(mapStore(mem), policy);
    // The first event is already outside the 1 ms window when the second arrives.
    center.add({ type: 'SECURITY_ALERT', severity: 'HIGH', title: 't', body: 'b1', deviceName: 'd', sensitive: false, createdAt: new Date(Date.now() - 10_000).toISOString() });
    const second = center.add({ type: 'SECURITY_ALERT', severity: 'HIGH', title: 't', body: 'b2', deviceName: 'd', sensitive: false });
    expect(second.grouped).toBe(false);
    expect(center.list()).toHaveLength(2);
  });

  it('clearExpired removes only notifications past retention', () => {
    const center = new NotificationCenter(mapStore(mem), DEFAULT_NOTIFICATION_POLICY);
    center.add({ type: 'PC_OFFLINE', severity: 'HIGH', title: 't', body: 'b', deviceName: 'd', sensitive: false, createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString() });
    center.add({ type: 'PC_OFFLINE', severity: 'HIGH', title: 't2', body: 'b', deviceName: 'd', sensitive: false });
    expect(center.clearExpired()).toBe(1);
    expect(center.list()).toHaveLength(1);
  });

  it('ack removes notifications', () => {
    const center = new NotificationCenter(mapStore(mem), DEFAULT_NOTIFICATION_POLICY);
    const { notification } = center.add({ type: 'PC_OFFLINE', severity: 'HIGH', title: 't', body: 'b', deviceName: 'd', sensitive: false });
    expect(center.ack([notification.id])).toBe(1);
    expect(center.list()).toHaveLength(0);
  });
});

describe('push provider honesty', () => {
  it('reports NOT CONFIGURED and never fakes delivery', async () => {
    const provider = createPushProvider({});
    const result = await provider.sendNotification('phone-1', {
      id: 'n',
      type: 'SECURITY_ALERT',
      severity: 'HIGH',
      title: 'Test',
      body: 'Body',
      createdAt: new Date().toISOString(),
      deviceName: 'd',
      sensitive: false,
    });
    expect(result.delivered).toBe(false);
    const status = await provider.getStatus();
    expect(status.configured).toBe(false);
  });
});

describe('approval interop', () => {
  it('companion approvals map onto the existing MemoryApprovalService lifecycle', async () => {
    const approvals = new MemoryApprovalService();
    const created = await approvals.create({
      userId: 'local-user',
      toolId: 'security.blockSource',
      risk: 'HIGH',
      reason: 'Repeated suspicious login activity.',
      input: { target: '203.0.113.7' },
      ttlMs: 5 * 60 * 1000,
    });
    expect(created.status).toBe('PENDING');
    await approvals.approve(created.id, 'local-user');
    await expect(approvals.approve(created.id, 'local-user')).rejects.toThrow(/already APPROVED/i);
  });
});

describe('protocol version', () => {
  it('is 1 and pinned', () => {
    expect(PROTOCOL_VERSION).toBe(1);
  });
});

// -- helpers ---------------------------------------------------------------

function mapStore(mem: Map<string, unknown>) {
  return { get: (k: string) => mem.get(k), set: (k: string, v: unknown) => mem.set(k, v) };
}

/** Small local sleep helper (vitest timers are real here). */
function await_promise(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
