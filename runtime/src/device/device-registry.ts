import os from 'os';
import { randomUUID } from 'crypto';
import { StateStore } from '../state';
import { ActivityAuditLog } from '../audit';
import {
  DeviceCapability,
  DeviceRecordV2,
  DiscoverDeviceInput,
  NetworkEnvironment,
  DEVICE_CAPABILITIES,
  DEFAULT_AUTHORIZED_CAPABILITIES,
} from './device-types';

const DEVICES_KEY = 'devices.v2';
const ENVIRONMENTS_KEY = 'networks';
const LOCAL_DEVICE_ID = 'local-computer';

export interface DeviceRegistryOptions {
  userId: string;
  localName?: string;
  audit: ActivityAuditLog;
  state: StateStore;
}

export interface AuthorizeOptions {
  capabilities?: string[];
}

const HOST_PATTERN = /^[a-zA-Z0-9.:_-]{1,255}$/;

/**
 * Authorized device registry. Discovery does NOT grant authorization:
 * a device moves DISCOVERED -> PENDING_AUTHORIZATION (pair) -> AUTHORIZED only
 * through an explicit user authorization act. Revocation immediately blocks
 * every action and records DEVICE_REVOKED; BLOCKED devices are terminal until
 * manually removed. All lifecycle events are audited.
 */
export class DeviceRegistry {
  private state: StateStore;
  private audit: ActivityAuditLog;
  private userId: string;
  private localName: string;

  constructor(opts: DeviceRegistryOptions) {
    this.state = opts.state;
    this.audit = opts.audit;
    this.userId = opts.userId;
    this.localName = opts.localName ?? 'MY COMPUTER';
    this.ensureDefaults();
  }

  private ensureDefaults() {
    const envs = this.state.get<NetworkEnvironment[]>(ENVIRONMENTS_KEY, []);
    if (!envs.some((e) => e.id === 'default')) {
      this.state.set(ENVIRONMENTS_KEY, [
        {
          id: 'default',
          name: 'Local environment',
          description: 'Local PC and user-authorized devices on this network.',
          authorizationStatus: 'UNSET',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        ...envs,
      ]);
    }
  }

  localDevice(): DeviceRecordV2 {
    return {
      id: LOCAL_DEVICE_ID,
      name: this.localName,
      kind: 'computer',
      host: os.hostname(),
      state: 'AUTHORIZED',
      capabilities: [
        'SYSTEM_INFO',
        'PROCESS_READ',
        'PROCESS_CONTROL',
        'SERVICE_READ',
        'SERVICE_CONTROL',
        'FILES_READ',
        'FILES_WRITE',
        'TERMINAL_EXECUTE',
        'NETWORK_INFO',
      ],
      owner: this.userId,
      environment: 'default',
      authorizationDate: new Date().toISOString(),
      authorizationVersion: 1,
      lastSeen: new Date().toISOString(),
    };
  }

  list(includeLocal = true): DeviceRecordV2[] {
    const devices = this.state.get<DeviceRecordV2[]>(DEVICES_KEY, []);
    return includeLocal ? [this.localDevice(), ...devices] : devices;
  }

  get(id: string): DeviceRecordV2 {
    if (id === LOCAL_DEVICE_ID) return this.localDevice();
    const device = this.state.get<DeviceRecordV2[]>(DEVICES_KEY, []).find((d) => d.id === id);
    if (!device) throw new DeviceError('DEVICE_NOT_FOUND', `Device ${id} is not registered.`);
    return device;
  }

  discover(input: DiscoverDeviceInput): DeviceRecordV2 {
    if (!HOST_PATTERN.test(input.host)) {
      throw new DeviceError('INVALID_HOST', 'Host must be a hostname or IP literal (letters, digits, dot, dash, colon).');
    }
    const environment = input.environment ?? 'default';
    this.getEnvironment(environment);
    const devices = this.state.get<DeviceRecordV2[]>(DEVICES_KEY, []);
    const duplicate = devices.find(
      (d) => d.environment === environment && d.host.toLowerCase() === input.host.toLowerCase()
    );
    if (duplicate && duplicate.state !== 'REVOKED') {
      throw new DeviceError('DEVICE_EXISTS', `A device on ${input.host} is already registered in this environment (${duplicate.state}).`);
    }
    if (devices.some((d) => d.name.toLowerCase() === input.name.trim().toLowerCase())) {
      throw new DeviceError('DEVICE_EXISTS', `A device named ${input.name} is already registered.`);
    }

    const now = new Date().toISOString();
    const device: DeviceRecordV2 = {
      id: randomUUID(),
      name: input.name.trim(),
      kind: input.kind ?? 'remote',
      host: input.host,
      state: 'DISCOVERED',
      capabilities: [],
      owner: this.userId,
      environment,
      fingerprint: input.fingerprint,
      agentId: input.agentId,
      mock: input.mock,
      notes: input.notes,
      discoveredAt: now,
    };
    this.state.set(DEVICES_KEY, [...devices, device]);
    this.audit.record({
      user: this.userId,
      device: device.id,
      environment,
      action: 'DEVICE_DISCOVERED',
      arguments: { host: input.host, name: device.name },
      approval: 'NOT_REQUIRED',
      result: 'SUCCESS',
    });
    return device;
  }

  pair(id: string): DeviceRecordV2 {
    const device = this.get(id);
    if (device.state === 'AUTHORIZED') {
      throw new DeviceError('DEVICE_ALREADY_AUTHORIZED', `Device ${device.name} is already authorized.`);
    }
    if (device.state === 'BLOCKED') {
      throw new DeviceError('DEVICE_BLOCKED', 'A blocked device cannot be paired.');
    }
    this.update(id, { state: 'PENDING_AUTHORIZATION', pairedAt: new Date().toISOString() });
    this.audit.record({
      user: this.userId,
      device: id,
      environment: device.environment,
      action: 'DEVICE_PAIR',
      arguments: { host: device.host, name: device.name },
      approval: 'AUTO',
      result: 'SUCCESS',
    });
    return this.get(id);
  }

  /** Real authorization act: only a PENDING device can be authorized. */
  authorize(id: string, opts?: AuthorizeOptions): DeviceRecordV2 {
    const device = this.get(id);
    if (device.state === 'DISCOVERED') {
      // pairing is the explicit intent signal before authorization
      throw new DeviceError('DEVICE_NOT_PAIRED', `Device ${device.name} has not been paired. Run devices pair first.`);
    }
    if (device.state !== 'PENDING_AUTHORIZATION') {
      throw new DeviceError('DEVICE_NOT_PENDING', `Device ${device.name} is ${device.state}; it must be pending before authorization.`);
    }

    const requested = normalizeCapabilities(opts?.capabilities ?? []);
    const capabilities = Array.from(new Set<DeviceCapability>([...DEFAULT_AUTHORIZED_CAPABILITIES, ...requested]));
    const now = new Date().toISOString();

    this.update(id, {
      state: 'AUTHORIZED',
      capabilities,
      authorizationDate: now,
      authorizationVersion: (device.authorizationVersion ?? 0) + 1,
      lastSeen: now,
      revokedAt: undefined,
      revokedReason: undefined,
    });
    this.audit.record({
      user: this.userId,
      device: id,
      environment: device.environment,
      action: 'DEVICE_AUTHORIZED',
      arguments: { capabilities, version: (device.authorizationVersion ?? 0) + 1 },
      approval: 'APPROVED',
      result: 'SUCCESS',
    });
    return this.get(id);
  }

  revoke(id: string, reason?: string): DeviceRecordV2 {
    const device = this.get(id);
    if (!['AUTHORIZED', 'PENDING_AUTHORIZATION', 'OFFLINE'].includes(device.state)) {
      throw new DeviceError('DEVICE_NOT_REVOCABLE', `Device ${device.name} is ${device.state} and cannot be revoked.`);
    }
    this.update(id, {
      state: 'REVOKED',
      revokedAt: new Date().toISOString(),
      revokedReason: reason,
    });
    this.audit.record({
      user: this.userId,
      device: id,
      environment: device.environment,
      action: 'DEVICE_REVOKED',
      arguments: { host: device.host, name: device.name, reason },
      approval: 'APPROVED',
      result: 'SUCCESS',
    });
    return this.get(id);
  }

  block(id: string, reason = 'blocked by security policy'): DeviceRecordV2 {
    const device = this.get(id);
    this.update(id, { state: 'BLOCKED', revokedReason: reason, revokedAt: new Date().toISOString() });
    this.audit.record({
      user: this.userId,
      device: id,
      environment: device.environment,
      action: 'DEVICE_BLOCKED',
      arguments: { host: device.host, cause: reason },
      approval: 'APPROVED',
      result: 'SUCCESS',
    });
    return this.get(id);
  }

  markSeen(id: string): DeviceRecordV2 {
    if (id === LOCAL_DEVICE_ID) return this.localDevice();
    const device = this.get(id);
    return this.update(id, { lastSeen: new Date().toISOString(), state: device.state === 'AUTHORIZED' ? 'AUTHORIZED' : device.state });
  }

  markOffline(id: string): DeviceRecordV2 {
    if (id === LOCAL_DEVICE_ID) return this.localDevice();
    const device = this.get(id);
    if (device.state === 'AUTHORIZED') return this.update(id, { state: 'OFFLINE' });
    return device;
  }

  markOnline(id: string): DeviceRecordV2 {
    const device = this.get(id);
    if (device.state === 'OFFLINE') return this.update(id, { state: 'AUTHORIZED' });
    return device;
  }

  /**
   * Single gate for "may this device perform this action now?". Checks the
   * device exists, is AUTHORIZED (not revoked/blocked/offline/pending) and was
   * granted the requested capability. All remote actions funnel through here
   * so authorization rules are never duplicated.
   */
  assertExecutable(id: string, capability: DeviceCapability): DeviceRecordV2 {
    if (id === LOCAL_DEVICE_ID) {
      return this.localDevice();
    }
    const device = this.get(id);
    if (device.state !== 'AUTHORIZED') {
      throw new DeviceError('DEVICE_NOT_AUTHORIZED', `Device ${device.name} is ${device.state}; it cannot run actions.`);
    }
    if (!device.capabilities.includes(capability)) {
      throw new DeviceError('CAPABILITY_NOT_GRANTED', `Device ${device.name} lacks capability ${capability}. Authorize it to grant this capability.`);
    }
    return device;
  }

  listEnvironments(): NetworkEnvironment[] {
    return this.state.get<NetworkEnvironment[]>(ENVIRONMENTS_KEY, []);
  }

  getEnvironment(id: string): NetworkEnvironment {
    const env = this.state.get<NetworkEnvironment[]>(ENVIRONMENTS_KEY, []).find((e) => e.id === id);
    if (!env) throw new DeviceError('ENVIRONMENT_NOT_FOUND', `Network environment ${id} not found.`);
    return env;
  }

  createEnvironment(input: { name: string; description?: string }): NetworkEnvironment {
    const envs = this.state.get<NetworkEnvironment[]>(ENVIRONMENTS_KEY, []);
    if (envs.some((e) => e.name.toLowerCase() === input.name.trim().toLowerCase())) {
      throw new DeviceError('ENVIRONMENT_EXISTS', `Environment ${input.name} already exists.`);
    }
    const now = new Date().toISOString();
    const env: NetworkEnvironment = {
      id: `env_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      name: input.name.trim(),
      description: input.description,
      authorizationStatus: 'UNSET',
      createdAt: now,
      updatedAt: now,
    };
    this.state.set(ENVIRONMENTS_KEY, [...envs, env]);
    return env;
  }

  remove(id: string): boolean {
    if (id === LOCAL_DEVICE_ID) return false;
    const devices = this.state.get<DeviceRecordV2[]>(DEVICES_KEY, []);
    const next = devices.filter((d) => d.id !== id);
    if (next.length === devices.length) return false;
    this.state.set(DEVICES_KEY, next);
    return true;
  }

  /** Forget everything: clears devices and environments (audit is preserved). */
  clearRegistry(): void {
    this.state.set(DEVICES_KEY, []);
    this.state.set(ENVIRONMENTS_KEY, [] as NetworkEnvironment[]);
    this.ensureDefaults();
  }

  private update(id: string, patch: Partial<DeviceRecordV2>): DeviceRecordV2 {
    const devices = this.state.get<DeviceRecordV2[]>(DEVICES_KEY, []);
    const index = devices.findIndex((d) => d.id === id);
    if (index === -1) throw new DeviceError('DEVICE_NOT_FOUND', `Device ${id} is not registered.`);
    const updated = { ...devices[index], ...patch } as DeviceRecordV2;
    devices[index] = updated;
    this.state.set(DEVICES_KEY, devices);
    return updated;
  }
}

export class DeviceError extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message);
    this.name = 'DeviceError';
  }
}

export function normalizeCapabilities(raw: string[]): DeviceCapability[] {
  const requested = Array.from(new Set(raw.map((c) => c.toUpperCase().trim()).filter(Boolean)));
  const known = new Set<string>(DEVICE_CAPABILITIES);
  const unknown = requested.filter((c) => !known.has(c));
  if (unknown.length > 0) {
    throw new DeviceError('UNKNOWN_CAPABILITY', `Unknown capabilities: ${unknown.join(', ')}. Known: ${DEVICE_CAPABILITIES.join(', ')}`);
  }
  return requested as DeviceCapability[];
}