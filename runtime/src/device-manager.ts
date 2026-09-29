import os from 'os';
import { randomUUID } from 'crypto';
import { StateStore } from './state';

export interface DeviceRecord {
  id: string;
  name: string;
  host: string;
  kind: 'computer' | 'remote';
  status: 'ONLINE' | 'OFFLINE' | 'AUTHORIZED';
  owner: string;
  agent: string;
  capabilities: string[];
  authorized: boolean;
  pairedAt?: string;
  lastSeen?: string;
  agentEnabled: boolean;
}

export interface PairDeviceInput {
  name: string;
  host: string;
  owner?: string;
}

const DEVICES_STATE_KEY = 'devices';

/**
 * Local device registry. The computer running BY AI always appears as
 * "MY COMPUTER" (ONLINE). Authorized remote devices are stored durably in the
 * runtime state store. Pairing must go through the approval system in the
 * caller (CLI / desktop).
 */
export class DeviceManager {
  constructor(private state: StateStore) {}

  localDevice(): DeviceRecord {
    const saved = this.state.get<{ agentEnabled: boolean }>('local-device', {
      agentEnabled: true,
    });
    const host = os.hostname();
    return {
      id: 'local-computer',
      name: 'MY COMPUTER',
      host,
      kind: 'computer',
      status: 'ONLINE',
      owner: os.userInfo().username,
      agent: 'BY AI',
      capabilities: ['Terminal', 'Filesystem', 'Security', 'Projects'],
      authorized: true,
      lastSeen: new Date().toISOString(),
      agentEnabled: saved.agentEnabled,
    };
  }

  list(): DeviceRecord[] {
    const devices = this.state.get<DeviceRecord[]>(DEVICES_STATE_KEY, []);
    return [this.localDevice(), ...devices];
  }

  get(id: string): DeviceRecord | null {
    if (id === 'local-computer') return this.localDevice();
    return this.state.get<DeviceRecord[]>(DEVICES_STATE_KEY, []).find((d) => d.id === id) ?? null;
  }

  /** The caller is responsible for ensuring approval was granted first. */
  pair(input: PairDeviceInput): DeviceRecord {
    const devices = this.state.get<DeviceRecord[]>(DEVICES_STATE_KEY, []);
    if (devices.some((d) => d.host.toLowerCase() === input.host.toLowerCase())) {
      throw new DeviceError('DEVICE_EXISTS', `Device ${input.host} is already registered.`);
    }
    const now = new Date().toISOString();
    const device: DeviceRecord = {
      id: randomUUID(),
      name: input.name || input.host,
      host: input.host,
      kind: 'remote',
      status: 'AUTHORIZED',
      owner: input.owner ?? os.userInfo().username,
      agent: 'BY AI',
      capabilities: ['Network'],
      authorized: true,
      pairedAt: now,
      lastSeen: now,
      agentEnabled: true,
    };
    this.state.set(DEVICES_STATE_KEY, [...devices, device]);
    return device;
  }

  unpair(id: string): boolean {
    const devices = this.state.get<DeviceRecord[]>(DEVICES_STATE_KEY, []);
    const next = devices.filter((d) => d.id !== id);
    if (next.length === devices.length) return false;
    this.state.set(DEVICES_STATE_KEY, next);
    return true;
  }

  /** Allow the user to disable the BY AI agent on MY COMPUTER. */
  setAgentEnabled(enabled: boolean): DeviceRecord {
    this.state.set('local-device', { agentEnabled: enabled });
    return this.localDevice();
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