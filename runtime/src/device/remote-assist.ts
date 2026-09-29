import { StateStore } from '../state';
import { ActivityAuditLog } from '../audit';
import { DeviceRegistry, DeviceError } from './device-registry';
import { DeviceCapability } from './device-types';

export type AssistSessionState = 'REQUESTED' | 'APPROVED' | 'ACTIVE' | 'ENDED' | 'REJECTED' | 'EXPIRED';

export interface RemoteAssistSession {
  id: string;
  deviceId: string;
  deviceName: string;
  userId: string;
  status: AssistSessionState;
  capabilities: DeviceCapability[];
  approvalId?: string;
  startedAt?: string;
  endedAt?: string;
  createdAt: string;
}

export interface AssistSessionOptions {
  ttlMs?: number;
}

const SESSIONS_KEY = 'assist.sessions';

/**
 * Assisted (human-in-the-loop) session lifecycle over an AUTHORIZED device.
 * A session must be REQUESTED -> APPROVED (with the device authorization) ->
 * ACTIVE before any assisted action; expiration and ending are enforced and
 * audited. Revoking the device in flight ends its sessions.
 */
export class RemoteAssistManager {
  private state: StateStore;
  private audit: ActivityAuditLog;
  private registry: DeviceRegistry;
  private userId: string;
  private ttlMs: number;

  constructor(opts: { state: StateStore; audit: ActivityAuditLog; registry: DeviceRegistry; userId: string } & AssistSessionOptions) {
    this.state = opts.state;
    this.audit = opts.audit;
    this.registry = opts.registry;
    this.userId = opts.userId;
    this.ttlMs = opts.ttlMs ?? 30 * 60 * 1000;
  }

  request(deviceId: string, capabilities: DeviceCapability[] = ['SYSTEM_INFO', 'PROCESS_READ', 'SERVICE_READ', 'NETWORK_INFO']): RemoteAssistSession {
    const device = this.registry.get(deviceId);
    if (device.state !== 'AUTHORIZED') {
      throw new DeviceError('DEVICE_NOT_AUTHORIZED', `Session requires an AUTHORIZED device (${device.name} is ${device.state}).`);
    }
    const sessions = this.listRaw();
    const now = new Date().toISOString();
    const session: RemoteAssistSession = {
      id: `ses_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      deviceId,
      deviceName: device.name,
      userId: this.userId,
      status: 'REQUESTED',
      capabilities,
      createdAt: now,
    };
    sessions.unshift(session);
    this.state.set(SESSIONS_KEY, sessions);
    this.audit.record({
      user: this.userId,
      device: deviceId,
      environment: device.environment,
      action: 'REMOTE.session.request',
      arguments: { capabilities },
      approval: 'NOT_REQUIRED',
      result: 'SUCCESS',
    });
    return session;
  }

  approve(id: string, approvalId?: string): RemoteAssistSession {
    const session = this.requireState(id, 'REQUESTED');
    const updated = { ...session, status: 'APPROVED' as const, approvalId };
    this.save(updated);
    this.audit.record({
      user: this.userId,
      device: session.deviceId,
      environment: this.environmentOf(session.deviceId),
      action: 'REMOTE.session.approve',
      arguments: { session: id },
      approval: 'APPROVED',
      result: 'SUCCESS',
    });
    return updated;
  }

  start(id: string): RemoteAssistSession {
    const session = this.requireState(id, 'APPROVED');
    const updated = { ...session, status: 'ACTIVE' as const, startedAt: new Date().toISOString() };
    this.save(updated);
    return updated;
  }

  end(id: string): RemoteAssistSession {
    const session = this.requireState(id, 'ACTIVE');
    const updated = { ...session, status: 'ENDED' as const, endedAt: new Date().toISOString() };
    this.save(updated);
    this.audit.record({
      user: this.userId,
      device: session.deviceId,
      environment: this.environmentOf(session.deviceId),
      action: 'REMOTE.session.end',
      arguments: { session: id },
      approval: 'NOT_REQUIRED',
      result: 'SUCCESS',
    });
    return updated;
  }

  reject(id: string): RemoteAssistSession {
    const session = this.requireState(id, 'REQUESTED');
    const updated = { ...session, status: 'REJECTED' as const, endedAt: new Date().toISOString() };
    this.save(updated);
    this.audit.record({
      user: this.userId,
      device: session.deviceId,
      environment: this.environmentOf(session.deviceId),
      action: 'REMOTE.session.reject',
      arguments: { session: id },
      approval: 'NOT_REQUIRED',
      result: 'SUCCESS',
    });
    return updated;
  }

  list(): RemoteAssistSession[] {
    const sessions = this.listRaw().map((s) => this.expireIfStale(s));
    this.state.set(SESSIONS_KEY, sessions);
    return sessions;
  }

  get(id: string): RemoteAssistSession {
    const session = this.list().find((s) => s.id === id);
    if (!session) throw new DeviceError('SESSION_NOT_FOUND', `Session ${id} not found.`);
    return session;
  }

  endAllForDevice(deviceId: string): number {
    let ended = 0;
    const sessions = this.list();
    for (const s of sessions) {
      if (s.deviceId === deviceId && s.status === 'ACTIVE') {
        this.save({ ...s, status: 'ENDED', endedAt: new Date().toISOString() });
        ended += 1;
      }
    }
    return ended;
  }

  private requireState(id: string, expected: AssistSessionState): RemoteAssistSession {
    const session = this.get(id);
    if (session.status !== expected) {
      throw new DeviceError('SESSION_BAD_STATE', `Session ${id} is ${session.status}; expected ${expected}.`);
    }
    return session;
  }

  private expireIfStale(session: RemoteAssistSession): RemoteAssistSession {
    if (session.status !== 'REQUESTED' && session.status !== 'APPROVED') return session;
    if (Date.now() - new Date(session.createdAt).getTime() > this.ttlMs) {
      return { ...session, status: 'EXPIRED', endedAt: new Date().toISOString() };
    }
    return session;
  }

  private environmentOf(deviceId: string): string {
    try {
      return this.registry.get(deviceId).environment;
    } catch {
      return 'default';
    }
  }

  private listRaw(): RemoteAssistSession[] {
    return this.state.get<RemoteAssistSession[]>(SESSIONS_KEY, []);
  }

  private save(session: RemoteAssistSession) {
    const sessions = this.listRaw().map((s) => (s.id === session.id ? session : s));
    this.state.set(SESSIONS_KEY, sessions);
  }
}