export type DeviceState =
  | 'DISCOVERED'
  | 'PENDING_AUTHORIZATION'
  | 'AUTHORIZED'
  | 'REVOKED'
  | 'OFFLINE'
  | 'BLOCKED';

export const DEVICE_KIND = ['computer', 'remote'] as const;
export type DeviceKind = (typeof DEVICE_KIND)[number];

export const DEVICE_CAPABILITIES = [
  'SYSTEM_INFO',
  'PROCESS_READ',
  'PROCESS_CONTROL',
  'SERVICE_READ',
  'SERVICE_CONTROL',
  'FILES_READ',
  'FILES_WRITE',
  'TERMINAL_EXECUTE',
  'NETWORK_INFO',
  'SCREEN_CAPTURE',
  'AUDIO',
  'CAMERA',
] as const;
export type DeviceCapability = (typeof DEVICE_CAPABILITIES)[number];

/**
 * Capabilities that are never granted during a normal authorization. They
 * enable screen/audio/camera capture (plain surveillance) or arbitrary write
 * access on the device. No covert behavior: these are only reachable after an
 * explicit, strongly-confirmed grant for a specific device.
 */
export const SENSITIVE_CAPABILITIES: DeviceCapability[] = [
  'SCREEN_CAPTURE',
  'AUDIO',
  'CAMERA',
];

export const CONTROL_CAPABILITIES: DeviceCapability[] = [
  'PROCESS_CONTROL',
  'SERVICE_CONTROL',
  'FILES_WRITE',
  'TERMINAL_EXECUTE',
];

/** The default, safe capability set granted when a device is authorized. */
export const DEFAULT_AUTHORIZED_CAPABILITIES: DeviceCapability[] = [
  'SYSTEM_INFO',
  'PROCESS_READ',
  'SERVICE_READ',
  'FILES_READ',
  'NETWORK_INFO',
];

export interface NetworkEnvironment {
  id: string;
  name: string;
  description?: string;
  authorizationStatus: 'AUTHORIZED' | 'PENDING' | 'UNSET';
  createdAt: string;
  updatedAt: string;
}

export interface DeviceRecordV2 {
  id: string;
  name: string;
  kind: DeviceKind;
  host: string;
  state: DeviceState;
  capabilities: DeviceCapability[];
  owner: string;
  environment: string;
  fingerprint?: string;
  discoveredAt?: string;
  pairedAt?: string;
  authorizationDate?: string;
  authorizationVersion?: number;
  lastSeen?: string;
  revokedAt?: string;
  revokedReason?: string;
  agentId?: string;
  mock?: boolean;
  notes?: string;
}

export interface DiscoverDeviceInput {
  name: string;
  host: string;
  kind?: DeviceKind;
  environment?: string;
  fingerprint?: string;
  agentId?: string;
  mock?: boolean;
  notes?: string;
}