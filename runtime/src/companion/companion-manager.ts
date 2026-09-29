import {
  DesktopStatusSummary,
  isNotificationType,
  NotificationPolicy,
  NotificationSeverity,
  NotificationType,
  PairingManager,
  PhonePermissions,
  RelayApprovalRequest,
  RelayCommandRequest,
  RelayNotification,
  RemoteCommandStatus,
  DEFAULT_NOTIFICATION_POLICY,
  DEFAULT_PHONE_PERMISSIONS,
  shouldPush,
} from '@by-ai-lab/companion';
import { createHash } from 'crypto';
import { StateStore } from '../state';
import { ActivityAuditLog } from '../audit';
import { RuntimeLogger } from '../logging';

/**
 * The desktop side of the BY AI companion system.
 *
 * Responsibilities:
 *   - pair phones (single-use expiring codes) and remember their permissions;
 *   - hold ONE outbound authenticated connection to the relay (the PC never
 *     opens a public port — spec 30/131);
 *   - publish notifications that pass the notification policy (grouping
 *     included), never containing secrets (spec 106);
 *   - receive remote read-only commands and run them through the REAL tools;
 *   - route phone approval decisions into the EXISTING ApprovalService
 *     (spec 132: the phone is never a bypass);
 *   - audit every remote action with redaction (spec 28).
 *
 * It NEVER: executes un-validated parameters, grants blanket permissions,
 * or invents delivery results.
 */

export interface CompanionDeviceRecord {
  deviceId: string;
  name: string;
  platform: string;
  permissions: PhonePermissions;
  pairedAt: string;
}

export interface CompanionCredentials {
  relayUrl: string;
  deviceId: string;
  /** Legacy plaintext token — present only when no secure store is configured. */
  token?: string;
  /** Secure-store reference when the token lives in the OS credential store. */
  tokenRef?: string;
  /** Masked, safe-to-display preview (never the token itself). */
  tokenMasked?: string;
}

export type CompanionConnectionState = 'OFFLINE' | 'CONNECTING' | 'CONNECTED' | 'AUTHENTICATION_ERROR' | 'NOT_CONFIGURED';

/** Events the desktop UI can subscribe to (never contains secrets). */
export type CompanionEvent =
  | { type: 'state' }
  | { type: 'notification'; notification: RelayNotification }
  | { type: 'phone_event'; text: string };

export interface CompanionManagerOptions {
  state: StateStore;
  audit: ActivityAuditLog;
  logger: RuntimeLogger;
  localUserId: string;
  desktopName?: string;
  desktopPlatform?: string;
  /** Executes a whitelisted read-only command against the real runtime. */
  runReadOnlyTool: (command: string, parameters: Record<string, unknown>) => Promise<unknown>;
  /** Runs a chat turn through the one and only BY AI agent. */
  handleChat?: (text: string) => Promise<{ text: string; error?: string }>;
  /** Approves or rejects through the existing approval service. */
  decideApproval?: (approvalId: string, decision: 'APPROVE' | 'REJECT') => Promise<void>;
  /** Real pending approvals (mapped to the wire form). */
  listPendingApprovals?: () => Promise<RelayApprovalRequest[]>;
  /** Honest desktop status for heartbeats and the phone home screen. */
  statusSummary?: () => Promise<DesktopStatusSummary | undefined>;
  heartbeatMs?: number;
  policy?: Partial<NotificationPolicy>;
  /**
   * Secure secret storage (Windows DPAPI or encrypted fallback). When present,
   * the companion relay token is stored OUTSIDE the plaintext state file and
   * mirrored inside it only in a masked preview form, so the state file can be
   * shared in diagnostics without leaking the token.
   */
  secrets?: {
    set(service: string, account: string, value: string): Promise<void>;
    get(service: string, account: string): Promise<string | undefined>;
    delete(service: string, account: string): Promise<void>;
  };
}

interface StoredPairingState {
  sessions: unknown[];
}

const DEVICES_KEY = 'companion.devices';
const CREDENTIALS_KEY = 'companion.desktopCredentials';

/** The only commands a phone may run with default (READ_ONLY) permissions. */
export const READ_ONLY_COMMANDS: Record<string, string> = {
  'system.info': 'Read live system information (CPU, memory, disks).',
  'security.scan': 'Run the read-only security scan.',
  'security.alerts': 'List recent security alerts.',
  'localmodel.status': 'Report the local AI (Ollama) status.',
  'status.summary': 'Report the desktop status summary.',
};

export class CompanionManager {
  private pairing: PairingManager;
  private policy: NotificationPolicy;
  private notifications: RelayNotification[] = [];
  private connectionState: CompanionConnectionState = 'NOT_CONFIGURED';
  private lastError: string | undefined;
  private connectedAt: string | undefined;
  private stopRequested = false;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private controller: AbortController | null = null;

  private eventListener: ((event: CompanionEvent) => void) | null = null;

  /** Live "NEW DEVICE REQUEST" events for the desktop UI (spec section 3). */
  private pairingRequestListener: ((request: {
    claimId: string;
    name: string;
    platform: string;
    requestedAt: string;
    expiresAt: string;
  }) => void) | null = null;

  setPairingRequestListener(fn: ((request: {
    claimId: string;
    name: string;
    platform: string;
    requestedAt: string;
    expiresAt: string;
  }) => void) | null): void {
    this.pairingRequestListener = fn;
  }

  /**
   * The desktop user's decision on a phone's pairing request. Sends the
   * authenticated PAIRING_DECIDE to the relay; the relay registers the phone
   * ONLY on approve. Never called automatically — always from the UI.
   */
  async decidePairing(claimId: string, decision: 'APPROVE' | 'REJECT'): Promise<{ ok: boolean; error?: string }> {
    if (!claimId || (decision !== 'APPROVE' && decision !== 'REJECT')) {
      return { ok: false, error: 'invalid pairing decision' };
    }
    const sent = await this.relayMessage({ v: 1, type: 'PAIRING_DECIDE', claimId, decision });
    this.opts.audit.record({
      user: this.opts.localUserId,
      device: 'THIS-PC',
      environment: 'default',
      action: 'COMPANION_PAIRING_DECISION',
      arguments: { claimId, decision },
      result: sent ? 'SUCCESS' : 'FAILED',
    });
    return sent ? { ok: true } : { ok: false, error: 'could not reach the relay' };
  }

  // -- secure file transfer (desktop = sender, phone = receiver) ---------------

  /** Hard safety cap independent of the relay's limit. */
  private static readonly MAX_SEND_BYTES = 25 * 1024 * 1024;

  /** True while a sendFile() is actively streaming chunks. */
  private sendingFile = false;

  get isSendingFile(): boolean {
    return this.sendingFile;
  }

  /**
   * Sends ONE user-selected file to ONE paired phone. Nothing is automatic:
   * the caller supplies the exact file bytes and destination; the phone must
   * APPROVE before any chunk is transmitted; the relay verifies the SHA-256
   * end to end; every step is audited; contents are never logged.
   */
  async sendFile(opts: {
    toDeviceId: string;
    filename: string;
    bytes: Uint8Array;
  }): Promise<{ ok: boolean; status?: string; transferId?: string; error?: string; friendly?: string }> {
    const MAX = CompanionManager.MAX_SEND_BYTES;
    if (!opts.toDeviceId || !opts.filename || !(opts.bytes instanceof Uint8Array) || opts.bytes.length === 0) {
      return { ok: false, error: 'INVALID_INPUT', friendly: 'BY AI couldn\u2019t complete that request.' };
    }
    if (opts.bytes.length > MAX) {
      return { ok: false, error: 'TOO_LARGE', friendly: 'That file is too large to transfer (max 25 MB).' };
    }
    if (this.sendingFile) {
      return { ok: false, error: 'BUSY', friendly: 'A file transfer is already in progress.' };
    }
    const credentials = await this.resolveCredentials();
    if (!credentials) {
      return { ok: false, error: 'NOT_CONFIGURED', friendly: 'Pair this PC with the relay first.' };
    }
    const sha256 = createHash('sha256').update(opts.bytes).digest('hex');
    this.sendingFile = true;
    try {
      const offerRes = await this.relayMessageDetailed({
        v: 1,
        type: 'FILE_TRANSFER_OFFER',
        toDeviceId: opts.toDeviceId,
        filename: opts.filename.split(/[\\/]/).pop() ?? opts.filename,
        size: opts.bytes.length,
        sha256,
      });
      if (!offerRes.ok || !offerRes.body?.transferId) {
        this.opts.audit.record({
          user: this.opts.localUserId,
          device: 'THIS-PC',
          environment: 'default',
          action: 'TRANSFER_REQUESTED',
          arguments: { to: opts.toDeviceId, filename: opts.filename, size: opts.bytes.length },
          result: 'FAILED',
          error: offerRes.error ?? 'offer rejected',
        });
        return { ok: false, error: offerRes.error ?? 'OFFER_FAILED', friendly: 'The phone couldn\u2019t receive that file right now.' };
      }
      const transferId = String(offerRes.body.transferId);
      this.opts.audit.record({
        user: this.opts.localUserId,
        device: 'THIS-PC',
        environment: 'default',
        action: 'TRANSFER_REQUESTED',
        arguments: { transferId, to: opts.toDeviceId, filename: opts.filename, size: opts.bytes.length },
        result: 'SUCCESS',
      });

      if (offerRes.body.status !== 'APPROVED') {
        const decision = await this.waitForPhoneDecision(transferId);
        if (decision !== 'APPROVED') {
          return { ok: false, status: decision, transferId, error: decision, friendly: decision === 'EXPIRED' ? 'The file transfer request expired.' : 'The transfer was declined on the phone.' };
        }
      }

      // Approved: stream chunks (relay re-hashes them as they pass through).
      const CHUNK = 64 * 1024;
      for (let offset = 0; offset < opts.bytes.length; offset += CHUNK) {
        const slice = opts.bytes.subarray(offset, Math.min(offset + CHUNK, opts.bytes.length));
        const sent = await this.relayMessageDetailed({
          v: 1,
          type: 'FILE_TRANSFER_CHUNK',
          transferId,
          seq: Math.floor(offset / CHUNK),
          dataB64: Buffer.from(slice).toString('base64'),
        });
        if (!sent.ok) {
          return { ok: false, transferId, error: 'CHUNK_FAILED', friendly: 'The file transfer failed partway.' };
        }
      }
      const complete = await this.relayMessageDetailed({ v: 1, type: 'FILE_TRANSFER_COMPLETE', transferId });
      const done = complete.ok && complete.body?.status === 'COMPLETED';
      this.opts.audit.record({
        user: this.opts.localUserId,
        device: 'THIS-PC',
        environment: 'default',
        action: done ? 'TRANSFER_COMPLETED' : 'TRANSFER_FAILED',
        arguments: { transferId, filename: opts.filename, size: opts.bytes.length },
        result: done ? 'SUCCESS' : 'FAILED',
        error: done ? undefined : complete.json?.error,
      });
      return done
        ? { ok: true, status: 'COMPLETED', transferId }
        : { ok: false, status: String(complete.body?.status ?? 'FAILED'), transferId, error: complete.json?.error, friendly: 'The file didn\u2019t arrive intact and was discarded.' };
    } finally {
      this.sendingFile = false;
    }
  }

  /** Polls the relay for the phone's consent on an offered transfer. */
  private async waitForPhoneDecision(transferId: string, timeoutMs = 120_000): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1_500));
      try {
        const credentials = await this.resolveCredentials();
        if (!credentials) return 'FAILED';
        const res = await fetch(`${credentials.relayUrl.replace(/\/$/, '')}/api/v1/transfer-status?transferId=${encodeURIComponent(transferId)}`, {
          headers: this.headers(credentials),
        });
        if (res.ok) {
          const body = (await res.json()) as { status?: string };
          const s = body.status ?? '';
          if (s === 'APPROVED') return 'APPROVED';
          if (s !== 'REQUESTED') return s || 'FAILED';
        }
      } catch {
        /* keep polling until the deadline */
      }
    }
    return 'EXPIRED';
  }

  /** The desktop UI subscribes here; emission failures must never break BY AI. */
  setEventListener(fn: ((event: CompanionEvent) => void) | null): void {
    this.eventListener = fn;
  }

  private emit(event: CompanionEvent): void {
    try {
      this.eventListener?.(event);
    } catch {
      /* a broken listener must not break the companion */
    }
  }

  constructor(private opts: CompanionManagerOptions) {
    this.pairing = new PairingManager(
      { get: (key) => opts.state.get(key, [] as unknown), set: (key, value) => opts.state.set(key, value) },
      { stateKey: 'companion.pairings' }
    );
    this.policy = { ...DEFAULT_NOTIFICATION_POLICY, ...opts.policy };
    // User-set category toggles survive restarts (spec 11).
    const savedByType = opts.state.get<Partial<Record<NotificationType, boolean>> | undefined>('companion.notificationPolicy', undefined);
    if (savedByType && typeof savedByType === 'object') {
      this.policy.byType = { ...this.policy.byType, ...savedByType };
    }
    this.connectionState = this.credentials() ? 'OFFLINE' : 'NOT_CONFIGURED';
  }

  /**
   * Enable/disable a notification category (spec 11). Persisted, audited,
   * and honest: unknown types return false instead of being invented.
   */
  setNotificationPreference(type: NotificationType, enabled: boolean): boolean {
    if (!isNotificationType(type)) return false;
    this.policy.byType = { ...this.policy.byType, [type]: enabled };
    this.opts.state.set('companion.notificationPolicy', this.policy.byType);
    this.opts.audit.record({
      user: this.opts.localUserId,
      device: 'THIS-PC',
      environment: 'default',
      action: 'COMPANION_NOTIFICATION_POLICY',
      arguments: { type, enabled },
      result: 'SUCCESS',
    });
    this.emit({ type: 'state' });
    return true;
  }

  getNotificationPolicy(): Partial<Record<NotificationType, boolean>> {
    return { ...this.policy.byType };
  }

  // -- pairing ---------------------------------------------------------------

  /**
   * Creates a single-use pairing code (shown as QR on the desktop).
   *
   * Relay-first: the phone claims the code at the relay, so the code must be
   * minted by the relay's own pairing store. Falls back to the local store
   * only when no relay is configured (tests / offline demos) — such a code
   * cannot be claimed by any phone and is labeled as such.
   */
  async createPairing(): Promise<{
    code: string;
    expiresAt: string;
    ttlSeconds: number;
    relayBaseUrl?: string;
    relayBacked: boolean;
  }> {
    const credentials = await this.resolveCredentials();
    if (credentials) {
      try {
        const res = await fetch(`${credentials.relayUrl.replace(/\/$/, '')}/api/v1/messages`, {
          method: 'POST',
          headers: this.headers(credentials),
          body: JSON.stringify({ v: 1, type: 'PAIRING_CREATE' }),
        });
        if (res.ok) {
          const body = (await res.json()) as {
            ok: boolean;
            code?: string;
            expiresAt?: string;
            ttlSeconds?: number;
            relayBaseUrl?: string;
          };
          if (body.ok && body.code && body.expiresAt) {
            this.opts.audit.record({
              user: this.opts.localUserId,
              device: 'THIS-PC',
              environment: 'default',
              action: 'COMPANION_PAIRING_CREATED',
              result: 'SUCCESS',
            });
            return {
              code: body.code,
              expiresAt: body.expiresAt,
              ttlSeconds: body.ttlSeconds ?? 600,
              // The relay's own address wins: the desktop may be talking to it
              // over loopback while the phone must use the LAN/public URL.
              relayBaseUrl: body.relayBaseUrl || credentials.relayUrl,
              relayBacked: true,
            };
          }
        }
      } catch {
        /* fall through to the honest local-only code */
      }
    }
    const session = this.pairing.createSession(credentials?.relayUrl);
    this.opts.audit.record({
      user: this.opts.localUserId,
      device: 'THIS-PC',
      environment: 'default',
      action: 'COMPANION_PAIRING_CREATED_LOCAL_ONLY',
      result: 'SUCCESS',
    });
    return {
      code: session.code,
      expiresAt: session.expiresAt,
      ttlSeconds: session.ttlSeconds,
      relayBaseUrl: credentials?.relayUrl,
      relayBacked: false,
    };
  }

  /**
   * Registers a phone that consumed one of our codes. The relay owns the
   * token hash; the desktop only records identity + permissions.
   */
  registerPhone(info: { deviceId: string; name: string; platform: string }): void {
    const devices = this.listDevices();
    const existing = devices.find((d) => d.deviceId === info.deviceId);
    if (existing) {
      existing.name = info.name;
      existing.platform = info.platform;
    } else {
      devices.push({
        deviceId: info.deviceId,
        name: info.name,
        platform: info.platform,
        permissions: { ...DEFAULT_PHONE_PERMISSIONS },
        pairedAt: new Date().toISOString(),
      });
    }
    this.opts.state.set(DEVICES_KEY, devices);
    this.emit({ type: 'state' });
    this.opts.audit.record({
      user: this.opts.localUserId,
      device: 'THIS-PC',
      environment: 'default',
      action: 'COMPANION_DEVICE_PAIRED',
      arguments: { deviceId: info.deviceId, name: info.name, platform: info.platform },
      result: 'SUCCESS',
    });
    void this.publishNotification({
      type: 'DEVICE_PAIRING',
      severity: 'INFO',
      title: 'Phone connected',
      body: `${info.name} (${info.platform}) was paired with BY AI.`,
      sensitive: false,
    });
  }

  listDevices(): CompanionDeviceRecord[] {
    return this.opts.state.get<CompanionDeviceRecord[]>(DEVICES_KEY, []);
  }

  /**
   * Replaces the local device list with the relay's authoritative one.
   *
   * The desktop used to own this list outright, which meant a phone revoked at
   * the relay (or by another desktop) still showed as paired here, and the
   * desktop's next state write could resurrect the revoked device. Phones are
   * now only ever added or removed because the relay said so. Permissions stay
   * desktop-owned and are preserved across the refresh; anything the relay no
   * longer knows about is dropped.
   */
  private reconcileDevices(remote: unknown[]): void {
    if (!Array.isArray(remote)) return;
    const local = this.listDevices();
    const next: CompanionDeviceRecord[] = [];
    for (const entry of remote) {
      if (!entry || typeof entry !== 'object') continue;
      const r = entry as { deviceId?: unknown; role?: unknown; name?: unknown; platform?: unknown; registeredAt?: unknown };
      const deviceId = typeof r.deviceId === 'string' ? r.deviceId : '';
      if (!deviceId || r.role !== 'PHONE') continue; // the desktop is not its own paired phone
      const previous = local.find((d) => d.deviceId === deviceId);
      next.push({
        deviceId,
        name: typeof r.name === 'string' ? r.name : 'Phone',
        platform: typeof r.platform === 'string' ? r.platform : 'unknown',
        permissions: previous?.permissions ?? { ...DEFAULT_PHONE_PERMISSIONS },
        pairedAt: typeof r.registeredAt === 'string' ? r.registeredAt : previous?.pairedAt ?? new Date().toISOString(),
      });
    }
    const before = local.map((d) => d.deviceId).sort().join(',');
    const after = next.map((d) => d.deviceId).sort().join(',');
    if (before === after) return;
    this.opts.state.set(DEVICES_KEY, next);
    this.emit({ type: 'state' });
  }

  setPermissions(deviceId: string, permissions: PhonePermissions): boolean {
    const devices = this.listDevices();
    const device = devices.find((d) => d.deviceId === deviceId);
    if (!device) return false;
    device.permissions = { ...permissions };
    this.opts.state.set(DEVICES_KEY, devices);
    this.opts.audit.record({
      user: this.opts.localUserId,
      device: 'THIS-PC',
      environment: 'default',
      action: 'COMPANION_PERMISSIONS_UPDATED',
      arguments: { deviceId, permissions },
      result: 'SUCCESS',
    });
    return true;
  }

  /** Test seam: exercises the relay-driven reconciliation without a live relay. */
  reconcileDevicesForTest(remote: unknown[]): void {
    this.reconcileDevices(remote);
  }

  revokeDevice(deviceId: string): boolean {
    const devices = this.listDevices();
    const next = devices.filter((d) => d.deviceId !== deviceId);
    if (next.length === devices.length) return false;
    this.opts.state.set(DEVICES_KEY, next);
    this.emit({ type: 'state' });
    void this.relayMessage({ v: 1, type: 'DEVICE_REVOKE', deviceId });
    this.opts.audit.record({
      user: this.opts.localUserId,
      device: 'THIS-PC',
      environment: 'default',
      action: 'COMPANION_DEVICE_REVOKED',
      arguments: { deviceId },
      result: 'SUCCESS',
    });
    return true;
  }

  // -- relay connection --------------------------------------------------------

  private credentials(): CompanionCredentials | undefined {
    const stored = this.opts.state.get<CompanionCredentials | undefined>(CREDENTIALS_KEY, undefined);
    return stored;
  }

  /**
   * Resolves the relay token: from secure storage when configured, otherwise
   * from the legacy plaintext state entry (backward compatible).
   */
  private async resolveToken(credentials: CompanionCredentials): Promise<string | undefined> {
    if (credentials.tokenRef) {
      try {
        const secret = await this.opts.secrets?.get('byai-companion', credentials.tokenRef);
        if (secret) return secret;
      } catch {
        /* fall through to legacy below */
      }
    }
    return credentials.token;
  }

  /**
   * Stores relay credentials (from `byai companion pair-desktop`).
   *
   * With secure storage configured, the raw token goes to the OS credential
   * store (DPAPI on Windows) and only a masked reference remains in the state
   * file. Without it, behavior is exactly as before (plaintext, honestly
   * labeled as such).
   */
  async setCredentials(credentials: CompanionCredentials): Promise<void> {
    if (this.opts.secrets && credentials.token) {
      const tokenRef = `desktop-${credentials.deviceId}`;
      const rawToken: string = credentials.token;
      try {
        await this.opts.secrets.set('byai-companion', tokenRef, rawToken);
        const masked =
          rawToken.length > 8
            ? `${rawToken.slice(0, 3)}…${rawToken.slice(-2)} (secured)`
            : '(secured)';
        this.opts.state.set(CREDENTIALS_KEY, {
          relayUrl: credentials.relayUrl,
          deviceId: credentials.deviceId,
          token: undefined,
          tokenRef,
          tokenMasked: masked,
        } as CompanionCredentials);
        this.connectionState = 'OFFLINE';
        return;
      } catch {
        // Secure storage failed — fall through to the honest legacy path.
      }
    }
    this.opts.state.set(CREDENTIALS_KEY, credentials);
    this.connectionState = 'OFFLINE';
  }

  getState(): {
    connection: CompanionConnectionState;
    connectedAt?: string;
    lastError?: string;
    relayUrl?: string;
    devices: CompanionDeviceRecord[];
    notifications: RelayNotification[];
    environment: 'DEVELOPMENT' | 'PRODUCTION' | 'UNKNOWN';
    notificationPolicy: Partial<Record<NotificationType, boolean>>;
  } {
    const credentials = this.credentials();
    return {
      connection: this.connectionState,
      connectedAt: this.connectedAt,
      lastError: this.lastError,
      relayUrl: credentials?.relayUrl,
      devices: this.listDevices(),
      notifications: this.listNotifications(50),
      environment: /localhost|127\.0\.0\.1|192\.168\.|10\./.test(credentials?.relayUrl ?? '') ? 'DEVELOPMENT' : 'UNKNOWN',
      notificationPolicy: this.getNotificationPolicy(),
    };
  }

  /**
   * Connects to the relay and keeps the connection alive until stop().
   * Uses fetch streaming (Node 18+/24), one POST for a single-use stream
   * ticket, one POST that becomes the live SSE stream.
   */
  async connect(): Promise<{ ok: boolean; detail: string }> {
    const credentials = await this.resolveCredentials();
    if (!credentials) return { ok: false, detail: 'Not configured: pair this desktop with the relay first.' };
    this.stopRequested = false;
    this.connectionState = 'CONNECTING';
    void this.streamLoop(credentials).catch((err) => {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.connectionState = this.stopRequested ? 'OFFLINE' : 'CONNECTING';
    });
    return { ok: true, detail: 'Connecting to the relay.' };
  }

  private async streamLoop(credentials: CompanionCredentials): Promise<void> {
    let backoffMs = 1_000;
    while (!this.stopRequested) {
      try {
        this.connectionState = 'CONNECTING';
        // Step 1: single-use stream ticket (authenticated).
        const ticketRes = await fetch(`${credentials.relayUrl.replace(/\/$/, '')}/api/v1/stream`, {
          method: 'POST',
          headers: this.headers(credentials),
          body: JSON.stringify({}),
        });
        if (ticketRes.status === 401) {
          this.connectionState = 'AUTHENTICATION_ERROR';
          this.lastError = 'The relay rejected this desktop token. Re-pair the desktop.';
          return;
        }
        if (!ticketRes.ok) throw new Error(`relay answered HTTP ${ticketRes.status}`);
        const { ticket } = (await ticketRes.json()) as { ticket: string };

        // Step 2: the live stream itself.
        this.controller = new AbortController();
        const streamRes = await fetch(`${credentials.relayUrl.replace(/\/$/, '')}/api/v1/stream`, {
          method: 'POST',
          headers: this.headers(credentials),
          body: JSON.stringify({ ticket }),
          signal: this.controller.signal,
        });
        if (!streamRes.ok || !streamRes.body) throw new Error(`stream answered HTTP ${streamRes.status}`);
        this.connectionState = 'CONNECTED';
        this.connectedAt = new Date().toISOString();
        this.lastError = undefined;
        backoffMs = 1_000;
        this.emit({ type: 'state' });
        this.opts.logger.runtime('COMPANION: relay stream connected.');
        await this.consumeStream(streamRes.body);
        this.connectionState = this.stopRequested ? 'OFFLINE' : 'CONNECTING';
      } catch (err) {
        if (this.stopRequested) break;
        this.lastError = err instanceof Error ? err.message : String(err);
        this.connectionState = 'CONNECTING';
        this.opts.logger.warn('runtime', `COMPANION: relay connection lost (${this.lastError}); reconnecting.`);
      }
      if (!this.stopRequested) {
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
        backoffMs = Math.min(backoffMs * 2, 30_000);
      }
    }
  }

  private async consumeStream(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep = buffer.indexOf('\n\n');
      while (sep >= 0) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const line = frame.split('\n').find((l) => l.startsWith('data: '));
        if (line) {
          try {
            await this.handleRelayEvent(JSON.parse(line.slice(6)));
          } catch (err) {
            this.opts.logger.warn('runtime', `COMPANION: bad relay event: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        sep = buffer.indexOf('\n\n');
      }
    }
  }

  private headers(credentials: CompanionCredentials): Record<string, string> {
    // Token may resolve asynchronously from the secure store; headers() builds
    // synchronously, so callers that stream await resolveCredentials first.
    return {
      'content-type': 'application/json',
      'x-byai-device': credentials.deviceId,
      'x-byai-token': credentials.token ?? '',
    };
  }

  /** Returns credentials with the token resolved from secure storage if any. */
  private async resolveCredentials(): Promise<CompanionCredentials | undefined> {
    const stored = this.credentials();
    if (!stored) return undefined;
    if (stored.tokenRef && !stored.token) {
      const token = await this.resolveToken(stored);
      if (!token) return undefined;
      return { ...stored, token };
    }
    return stored;
  }

  private async relayMessage(message: unknown): Promise<boolean> {
    const credentials = await this.resolveCredentials();
    if (!credentials) return false;
    try {
      const res = await fetch(`${credentials.relayUrl.replace(/\/$/, '')}/api/v1/messages`, {
        method: 'POST',
        headers: this.headers(credentials),
        body: JSON.stringify(message),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * relayMessage with the parsed JSON body and error code — needed by the
   * file-transfer flow, which must read transferId/status/error. Failures are
   * returned as data, never thrown, and never contain secrets.
   */
  private async relayMessageDetailed(message: unknown): Promise<{ ok: boolean; status: number; body?: Record<string, unknown>; error?: string; json?: { error?: string } }> {
    const credentials = await this.resolveCredentials();
    if (!credentials) return { ok: false, status: 0, error: 'NOT_CONFIGURED' };
    try {
      const res = await fetch(`${credentials.relayUrl.replace(/\/$/, '')}/api/v1/messages`, {
        method: 'POST',
        headers: this.headers(credentials),
        body: JSON.stringify(message),
      });
      let body: Record<string, unknown> | undefined;
      try {
        body = (await res.json()) as Record<string, unknown>;
      } catch {
        body = undefined;
      }
      const errCode = body && typeof body.error === 'string' ? body.error : res.ok ? undefined : `HTTP_${res.status}`;
      return { ok: res.ok, status: res.status, body, error: errCode, json: { error: errCode } };
    } catch (err) {
      return { ok: false, status: 0, error: err instanceof Error ? err.name : 'NETWORK' };
    }
  }

  stop(): void {
    this.stopRequested = true;
    this.heartbeatTimer && clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    this.controller?.abort();
    this.controller = null;
    this.connectionState = this.credentials() ? 'OFFLINE' : 'NOT_CONFIGURED';
  }

  /** Starts heartbeat + approval sync timers (called with the stream). */
  startHeartbeat(): void {
    if (this.heartbeatTimer) return;
    const every = this.opts.heartbeatMs ?? 30_000;
    this.heartbeatTimer = setInterval(() => {
      void (async () => {
        const summary = this.opts.statusSummary ? await this.opts.statusSummary() : undefined;
        await this.relayMessage({ v: 1, type: 'HEARTBEAT', statusSummary: summary });
        const pending = this.opts.listPendingApprovals ? await this.opts.listPendingApprovals() : [];
        if (pending.length) await this.relayMessage({ v: 1, type: 'APPROVAL_PUBLISH', approvals: pending });
      })().catch(() => undefined);
    }, every);
  }

  // -- events from the relay ------------------------------------------------------

  private async handleRelayEvent(event: { type?: string } & Record<string, unknown>): Promise<void> {
    switch (event.type) {
      case 'WELCOME':
        this.startHeartbeat();
        {
          const summary = this.opts.statusSummary ? await this.opts.statusSummary() : undefined;
          await this.relayMessage({ v: 1, type: 'HEARTBEAT', statusSummary: summary });
        }
        return;
      case 'DEVICE_PAIRED':
        this.registerPhone({
          deviceId: String(event.deviceId),
          name: String(event.name ?? 'Phone'),
          platform: String(event.platform ?? 'unknown'),
        });
        return;
      case 'DEVICE_LIST':
        this.reconcileDevices(event.devices as unknown[]);
        return;
      case 'PAIRING_REQUEST': {
        const request = event.request as
          | { claimId?: unknown; name?: unknown; platform?: unknown; requestedAt?: unknown; expiresAt?: unknown }
          | undefined;
        this.pairingRequestListener?.({
          claimId: String(request?.claimId ?? ''),
          name: String(request?.name ?? 'Phone'),
          platform: String(request?.platform ?? 'unknown'),
          requestedAt: String(request?.requestedAt ?? new Date().toISOString()),
          expiresAt: String(request?.expiresAt ?? ''),
        });
        return;
      }
      case 'COMMAND_INCOMING':
        await this.handleRemoteCommand(event.command as RelayCommandRequest);
        return;
      case 'APPROVAL_DECISION':
        await this.handleApprovalDecision(String(event.approvalId), event.decision === 'APPROVE' ? 'APPROVE' : 'REJECT');
        return;
      case 'CHAT_INCOMING':
        await this.handlePhoneChat(String(event.messageId), String(event.text ?? ''));
        return;
      default:
        return; // notifications, status, etc. are phone-facing
    }
  }

  // -- remote commands -------------------------------------------------------------

  private async handleRemoteCommand(request: RelayCommandRequest): Promise<void> {
    const started = Date.now();
    const phone = this.listDevices().find((d) => d.deviceId === request.fromDeviceId);
    const sendStatus = (status: RemoteCommandStatus, extra?: { result?: unknown; error?: string }): Promise<boolean> =>
      this.relayMessage({ v: 1, type: 'COMMAND_RESULT', commandId: request.commandId, status, ...extra });

    // Permission gate (spec 19/20/36): default READ_ONLY only.
    if (!phone || !phone.permissions.runReadOnlyTools) {
      await sendStatus('REJECTED', { error: 'The phone does not have permission to run commands.' });
      this.opts.audit.record({
        user: this.opts.localUserId,
        device: request.fromDeviceId,
        environment: 'default',
        action: `REMOTE ${request.command}`,
        arguments: request.parameters,
        approval: 'REJECTED',
        result: 'REJECTED',
        error: 'missing permission',
      });
      return;
    }

    await sendStatus('RECEIVED');

    if (!READ_ONLY_COMMANDS[request.command]) {
      await sendStatus('REJECTED', {
        error: `"${request.command}" is not an allowed remote command. Allowed: ${Object.keys(READ_ONLY_COMMANDS).join(', ')}.`,
      });
      this.opts.audit.record({
        user: this.opts.localUserId,
        device: request.fromDeviceId,
        environment: 'default',
        action: `REMOTE ${request.command}`,
        arguments: request.parameters,
        approval: 'REJECTED',
        result: 'REJECTED',
        error: 'command not in read-only allowlist',
      });
      return;
    }

    await sendStatus('EXECUTING');
    try {
      const result = await this.opts.runReadOnlyTool(request.command, request.parameters);
      await sendStatus('COMPLETED', { result });
      this.emit({ type: 'phone_event', text: `Remote ${request.command} COMPLETED (${phone.name}).` });
      this.opts.audit.record({
        user: this.opts.localUserId,
        device: request.fromDeviceId,
        environment: 'default',
        action: `REMOTE ${request.command}`,
        arguments: request.parameters,
        approval: 'NOT_REQUIRED',
        result: 'SUCCESS',
        durationMs: Date.now() - started,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await sendStatus('FAILED', { error: message });
      this.opts.audit.record({
        user: this.opts.localUserId,
        device: request.fromDeviceId,
        environment: 'default',
        action: `REMOTE ${request.command}`,
        arguments: request.parameters,
        approval: 'NOT_REQUIRED',
        result: 'FAILED',
        error: message,
        durationMs: Date.now() - started,
      });
    }
  }

  // -- approvals -----------------------------------------------------------------

  private async handleApprovalDecision(approvalId: string, decision: 'APPROVE' | 'REJECT'): Promise<void> {
    if (!this.opts.decideApproval) return;
    try {
      await this.opts.decideApproval(approvalId, decision);
      this.opts.audit.record({
        user: this.opts.localUserId,
        device: 'PHONE',
        environment: 'default',
        action: 'REMOTE APPROVAL DECISION',
        arguments: { approvalId, decision },
        approval: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
        result: 'SUCCESS',
      });
    } catch (err) {
      this.opts.audit.record({
        user: this.opts.localUserId,
        device: 'PHONE',
        environment: 'default',
        action: 'REMOTE APPROVAL DECISION',
        arguments: { approvalId, decision },
        approval: decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
        result: 'FAILED',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // -- phone chat ------------------------------------------------------------------

  private async handlePhoneChat(messageId: string, text: string): Promise<void> {
    const trimmed = text.trim().slice(0, 8_000);
    if (!trimmed) return;
    if (!this.opts.handleChat) {
      await this.relayMessage({ v: 1, type: 'CHAT_RESULT', messageId, text: '', error: 'The desktop cannot answer right now.' });
      return;
    }
    try {
      const answer = await this.opts.handleChat(trimmed);
      await this.relayMessage({ v: 1, type: 'CHAT_RESULT', messageId, text: answer.text, error: answer.error });
    } catch (err) {
      await this.relayMessage({
        v: 1,
        type: 'CHAT_RESULT',
        messageId,
        text: '',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // -- notifications -----------------------------------------------------------------

  /**
   * Publishes an event to phones through the relay when the notification
   * policy allows it. Every event (pushed or not) is kept for the desktop
   * notification center. Grouping collapses repeated events (spec 51/52).
   */
  async publishNotification(event: {
    type: NotificationType;
    severity: NotificationSeverity;
    title: string;
    body: string;
    sensitive: boolean;
    privacySummary?: string;
    relatedAlertId?: string;
    relatedCommandId?: string;
    deepLink?: string;
  }): Promise<{ pushed: boolean; reason: string; notification: RelayNotification }> {
    const { notification, grouped } = this.addLocal(event);
    const decision = shouldPush(notification, this.policy);
    if (!decision.push) {
      return { pushed: false, reason: decision.reason, notification };
    }
    const sent = await this.relayMessage({ v: 1, type: 'NOTIFICATION_PUBLISH', notification });
    this.opts.logger.runtime(
      `COMPANION notify: ${notification.severity} ${notification.type}${grouped ? ` (grouped, x${notification.groupCount})` : ''} -> ${sent ? 'relay' : 'relay unreachable'}`
    );
    this.emit({ type: 'notification', notification });
    return { pushed: sent, reason: decision.reason, notification };
  }

  private addLocal(event: {
    type: NotificationType;
    severity: NotificationSeverity;
    title: string;
    body: string;
    sensitive: boolean;
    privacySummary?: string;
    relatedAlertId?: string;
    relatedCommandId?: string;
    deepLink?: string;
  }): { notification: RelayNotification; grouped: boolean } {
    const key = event.relatedAlertId ?? event.relatedCommandId ?? `type:${event.type}`;
    const existing = this.notifications.find(
      (n) => n.groupKey === key && Date.now() - Date.parse(n.createdAt) < this.policy.groupWindowMs
    );
    if (existing) {
      existing.groupCount = (existing.groupCount ?? 1) + 1;
      existing.body = event.body;
      existing.severity = event.severity;
      return { notification: existing, grouped: true };
    }
    const notification: RelayNotification = {
      id: `nt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      type: event.type,
      severity: event.severity,
      title: event.title,
      body: event.body,
      createdAt: new Date().toISOString(),
      deviceName: this.opts.desktopName ?? 'BY AI Desktop',
      sensitive: event.sensitive,
      privacySummary: event.privacySummary,
      relatedAlertId: event.relatedAlertId,
      relatedCommandId: event.relatedCommandId,
      deepLink: event.deepLink,
      groupKey: key,
      groupCount: 1,
    };
    this.notifications = [notification, ...this.notifications].slice(0, 200);
    return { notification, grouped: false };
  }

  listNotifications(limit = 50): RelayNotification[] {
    return this.notifications.slice(0, limit);
  }

  markNotificationsRead(ids: string[]): number {
    const set = new Set(ids);
    const before = this.notifications.length;
    this.notifications = this.notifications.filter((n) => !set.has(n.id));
    return before - this.notifications.length;
  }
}

/** A phone pairing request surfaced to the desktop for confirmation. */
export interface CompanionPairingRequestView {
  claimId: string;
  name: string;
  platform: string;
  requestedAt: string;
  expiresAt: string;
}

/** Kept for tests that want the stored pairing snapshot shape. */
export interface CompanionPairingSnapshot extends StoredPairingState {}
