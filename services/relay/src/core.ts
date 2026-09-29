import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import {
  DEFAULT_VALIDATION_LIMITS,
  RelayApprovalRequest,
  RelayNotification,
  RemoteCommandStatus,
  validateClientMessage,
} from '@by-ai-lab/companion';

/**
 * BY AI relay core (spec 29, 83).
 *
 * The relay is a POST OFFICE, not a brain. It:
 *   - authenticates devices (bearer token, SHA-256 hashed at rest);
 *   - routes messages between the paired phone(s) and the desktop;
 *   - stores a bounded notification history and pending approvals;
 *   - rate-limits and validates every message.
 *
 * It NEVER executes commands, never holds desktop credentials beyond the
 * hashed device tokens, and never accepts an unauthenticated device. All
 * command logic, permissions and approvals live on the desktop.
 */

export interface RelayDevice {
  deviceId: string;
  role: 'PHONE' | 'DESKTOP';
  name: string;
  platform: string;
  tokenHash: string;
  registeredAt: string;
  lastSeenAt?: string;
  online: boolean;
}

export interface StoredCommand {
  commandId: string;
  fromDeviceId: string;
  targetDeviceId: string;
  command: string;
  parameters: Record<string, unknown>;
  status: RemoteCommandStatus;
  createdAt: string;
  updatedAt: string;
  result?: unknown;
  error?: string;
}

export interface RelayStateLike {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}

export interface RelayOptions {
  /** Persisted under a single state file (JSON). */
  store: RelayStateLike;
  environment?: 'DEVELOPMENT' | 'PRODUCTION';
  /** Max requests per minute per device. */
  rateLimitPerMinute?: number;
  /** Pending commands expire after this long without a result (ms). */
  commandTtlMs?: number;
}

const DEVICES_KEY = 'relay.devices';
const NOTIFICATIONS_KEY = 'relay.notifications';
const COMMANDS_KEY = 'relay.commands';

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export class RelayCore {
  readonly environment: 'DEVELOPMENT' | 'PRODUCTION';
  private devices = new Map<string, RelayDevice>();
  private notifications: RelayNotification[] = [];
  private commands = new Map<string, StoredCommand>();
  private rate = new Map<string, { minute: number; count: number }>();
  private readonly rateLimit: number;
  private readonly commandTtlMs: number;

  constructor(private opts: RelayOptions) {
    this.environment = opts.environment ?? 'DEVELOPMENT';
    this.rateLimit = opts.rateLimitPerMinute ?? 120;
    this.commandTtlMs = opts.commandTtlMs ?? 10 * 60 * 1000;
    const savedDevices = opts.store.get(DEVICES_KEY);
    if (Array.isArray(savedDevices)) {
      for (const d of savedDevices as RelayDevice[]) {
        if (d?.deviceId) this.devices.set(d.deviceId, { ...d, online: false });
      }
    }
    const savedNotifications = opts.store.get(NOTIFICATIONS_KEY);
    if (Array.isArray(savedNotifications)) this.notifications = savedNotifications as RelayNotification[];
    const savedCommands = opts.store.get(COMMANDS_KEY);
    if (Array.isArray(savedCommands)) {
      for (const c of savedCommands as StoredCommand[]) {
        if (c?.commandId) this.commands.set(c.commandId, c);
      }
    }
  }

  // -- device administration -------------------------------------------------

  /** Registers a device created through pairing (token already hashed). */
  registerDevice(device: Omit<RelayDevice, 'online' | 'registeredAt'> & { registeredAt?: string }): RelayDevice {
    const full: RelayDevice = {
      ...device,
      online: false,
      registeredAt: device.registeredAt ?? new Date().toISOString(),
    };
    this.devices.set(full.deviceId, full);
    this.persistDevices();
    return full;
  }

  listDevices(): RelayDevice[] {
    return Array.from(this.devices.values());
  }

  getDevice(deviceId: string): RelayDevice | undefined {
    return this.devices.get(deviceId);
  }

  /** Immediate, permanent revocation (spec 61/62). */
  revokeDevice(deviceId: string): boolean {
    const existed = this.devices.delete(deviceId);
    if (existed) this.persistDevices();
    return existed;
  }

  desktopDevice(): RelayDevice | undefined {
    return Array.from(this.devices.values()).find((d) => d.role === 'DESKTOP');
  }

  isDesktopOnline(): boolean {
    const desktop = this.desktopDevice();
    return desktop?.online === true;
  }

  // -- authentication ---------------------------------------------------------

  /**
   * Bearer-token authentication. Tokens are SHA-256 hashed at rest; the
   * comparison is timing-safe. Marks the device seen/online on success.
   */
  authenticate(deviceId: string, presentedToken: string): RelayDevice | undefined {
    const device = this.devices.get(deviceId);
    if (!device || !presentedToken) return undefined;
    const presented = Buffer.from(sha256Hex(presentedToken), 'hex');
    const stored = Buffer.from(device.tokenHash, 'hex');
    if (presented.length !== stored.length || !timingSafeEqual(presented, stored)) {
      return undefined;
    }
    device.lastSeenAt = new Date().toISOString();
    device.online = true;
    this.devices.set(deviceId, device);
    this.persistDevices();
    return device;
  }

  markOffline(deviceId: string): void {
    const device = this.devices.get(deviceId);
    if (device?.online) {
      device.online = false;
      device.lastSeenAt = new Date().toISOString();
      this.persistDevices();
    }
  }

  /** Rate limiting per device (spec 83). Returns false when over the limit. */
  allowRequest(deviceId: string): boolean {
    const minute = Math.floor(Date.now() / 60_000);
    const entry = this.rate.get(deviceId);
    if (!entry || entry.minute !== minute) {
      this.rate.set(deviceId, { minute, count: 1 });
      return true;
    }
    entry.count++;
    return entry.count <= this.rateLimit;
  }

  // -- validation --------------------------------------------------------------

  /**
   * Validates a raw client message against the wire protocol. Returns the
   * typed message or an error string. Wrong input is rejected, never thrown.
   */
  validate(raw: unknown): { message: ReturnType<typeof validateClientMessage> extends { message: infer M } ? M : never } | { error: string } {
    return validateClientMessage(raw, DEFAULT_VALIDATION_LIMITS) as
      | { message: ReturnType<typeof validateClientMessage> extends { message: infer M } ? M : never }
      | { error: string };
  }

  // -- stores -------------------------------------------------------------------

  addNotification(notification: RelayNotification): void {
    this.notifications = [notification, ...this.notifications].slice(0, 500);
    this.opts.store.set(NOTIFICATIONS_KEY, this.notifications);
  }

  listNotifications(limit = 50): RelayNotification[] {
    return this.notifications.slice(0, limit);
  }

  ackNotifications(ids: string[]): number {
    const set = new Set(ids);
    const before = this.notifications.length;
    this.notifications = this.notifications.filter((n) => !set.has(n.id));
    this.opts.store.set(NOTIFICATIONS_KEY, this.notifications);
    return before - this.notifications.length;
  }

  pendingApprovals(): RelayApprovalRequest[] {
    return this.pendingApprovalCache;
  }

  private pendingApprovalCache: RelayApprovalRequest[] = [];

  setPendingApprovals(approvals: RelayApprovalRequest[]): void {
    this.pendingApprovalCache = approvals.slice(0, 20);
  }

  trackCommand(command: StoredCommand): StoredCommand {
    this.commands.set(command.commandId, command);
    this.persistCommands();
    return command;
  }

  updateCommandStatus(commandId: string, status: RemoteCommandStatus, extra?: { result?: unknown; error?: string }): StoredCommand | undefined {
    const command = this.commands.get(commandId);
    if (!command) return undefined;
    command.status = status;
    command.updatedAt = new Date().toISOString();
    if (extra?.result !== undefined) command.result = extra.result;
    if (extra?.error !== undefined) command.error = extra.error;
    this.commands.set(commandId, command);
    this.persistCommands();
    return command;
  }

  getCommand(commandId: string): StoredCommand | undefined {
    return this.commands.get(commandId);
  }

  /** Expires stale QUEUED/SENT/RECEIVED commands (spec 26/27 honesty). */
  expireStaleCommands(now: number = Date.now()): number {
    let expired = 0;
    for (const command of this.commands.values()) {
      const active = ['QUEUED', 'SENT', 'RECEIVED', 'WAITING_FOR_APPROVAL', 'APPROVED', 'EXECUTING'].includes(command.status);
      if (active && now - Date.parse(command.createdAt) > this.commandTtlMs) {
        command.status = 'EXPIRED';
        command.updatedAt = new Date().toISOString();
        command.error = 'The command expired before the desktop could complete it.';
        expired++;
      }
    }
    if (expired) this.persistCommands();
    return expired;
  }

  private persistDevices(): void {
    this.opts.store.set(DEVICES_KEY, Array.from(this.devices.values()));
  }

  private persistCommands(): void {
    this.opts.store.set(COMMANDS_KEY, Array.from(this.commands.values()).slice(0, 200));
  }
}

/** Fresh random pairing-session id for logs (never a secret). */
export function newSessionId(): string {
  return randomBytes(8).toString('hex');
}
