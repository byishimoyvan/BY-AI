import fs from 'fs';
import http from 'http';
import path from 'path';
import { randomBytes } from 'crypto';
import {
  DesktopStatusSummary,
  FileTransferManager,
  FileTransferError,
  FileTransferRequest,
  FileTransferRequestView,
  PairingManager,
  PushNotificationProvider,
  RelayCommandRequest,
  RelayToClient,
  RelayNotification,
} from '@by-ai-lab/companion';
import { RelayCore, RelayDevice, sha256Hex } from './core';

/**
 * BY AI relay server (spec 29, 81, 83, 112).
 *
 * Transport model (no extra dependencies):
 *   - server -> client: Server-Sent Events (a real-time push channel, spec 81
 *     explicitly allows SSE);
 *   - client -> server: authenticated POST /api/v1/messages.
 *
 * Security model:
 *   - Every device authenticates with its device token (hashed at rest,
 *     timing-safe compare). Streams are bound to a 60-second single-use
 *     ticket so tokens never appear in URLs or logs.
 *   - The relay routes and stores; it never executes. Desktop commands and
 *     chat text are delivered to the desktop, which applies its own
 *     permissions, risk classification and approvals.
 *   - Rate limiting, protocol validation and device revocation are enforced
 *     here for every request.
 *   - The mobile companion app is served from ./public (static files only).
 *
 * Development runs on a configurable port (default 8787) — never 3000.
 */

interface StreamClient {
  deviceId: string;
  role: 'PHONE' | 'DESKTOP';
  res: import('http').ServerResponse;
  since: number;
}

export interface RelayServerOptions {
  core: RelayCore;
  pairing: PairingManager;
  push: PushNotificationProvider;
  port: number;
  /** Where the QR code points (e.g. http://192.168.1.20:8787). */
  publicBaseUrl?: string;
  /** Directory with the static companion app (public/). */
  publicDir?: string;
  /** Called for every security-relevant relay event. */
  onSecurityEvent?: (event: { type: string; detail: string }) => void;
  log?: (line: string) => void;
  /** Secure file-transfer state machine (created with defaults when omitted). */
  fileTransfers?: FileTransferManager;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const TICKET_TTL_MS = 60_000;

export class RelayServer {
  private streams = new Map<string, StreamClient>();
  private tickets = new Map<string, { deviceId: string; expiresAt: number }>();
  private chatTargets = new Map<string, { phoneId: string; expiresAt: number }>();
  private server: http.Server | null = null;
  private desktopLastSeenSummary: DesktopStatusSummary | undefined;
  private desktopLastSeenAt: string | undefined;
  private transfers: FileTransferManager;

  private sweepChatTargets(): void {
    for (const [key, value] of Array.from(this.chatTargets.entries())) {
      if (value.expiresAt < Date.now()) this.chatTargets.delete(key);
    }
  }

  constructor(private opts: RelayServerOptions) {
    this.transfers =
      opts.fileTransfers ??
      new FileTransferManager({
        events: {
          onEvent: (e) => {
            const t = e.transfer;
            if (e.kind === 'REQUESTED' || e.kind === 'APPROVED' || e.kind === 'REJECTED' || e.kind === 'CANCELLED' || e.kind === 'EXPIRED') {
              this.send(t.toDeviceId, { v: 1, type: 'FILE_TRANSFER_REQUEST', transfer: this.toTransferView(t) });
            }
            if (e.kind === 'REJECTED' || e.kind === 'CANCELLED' || e.kind === 'EXPIRED' || e.kind === 'COMPLETED' || e.kind === 'FAILED') {
              this.send(t.fromDeviceId, { v: 1, type: 'FILE_TRANSFER_RESULT', transferId: t.transferId, status: t.status, reason: t.reason });
            }
          },
        },
      });
  }

  get address(): string {
    return `http://127.0.0.1:${this.opts.port}`;
  }

  /** The last status summary the desktop heartbeat reported, if any. */
  get lastStatusSummary(): DesktopStatusSummary | undefined {
    return this.desktopLastSeenSummary;
  }

  get lastDesktopSeenAt(): string | undefined {
    return this.desktopLastSeenAt;
  }

  async listen(): Promise<void> {
    const server = http.createServer((req, res) => {
      void this.handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'internal relay error' }));
      });
    });
    server.on('clientError', (_err, socket) => socket.destroy());
    this.server = server;
    await new Promise<void>((resolve) => server.listen(this.opts.port, '0.0.0.0', resolve));
  }

  close(): void {
    for (const client of this.streams.values()) {
      try {
        client.res.end();
      } catch {
        /* closing anyway */
      }
    }
    this.streams.clear();
    this.server?.close();
    this.server = null;
  }

  /** Pushes a RelayToClient event into a device's live stream. */
  private send(deviceId: string, event: RelayToClient): boolean {
    const client = Array.from(this.streams.values()).find((c) => c.deviceId === deviceId);
    if (!client) return false;
    try {
      client.res.write(`data: ${JSON.stringify(event)}\n\n`);
      return true;
    } catch {
      this.dropStream(deviceId);
      return false;
    }
  }

  private dropStream(deviceId: string): void {
    for (const [key, client] of Array.from(this.streams.entries())) {
      if (client.deviceId === deviceId) {
        this.streams.delete(key);
        this.opts.core.markOffline(deviceId);
      }
    }
  }

  /** Broadcasts to every live phone stream. */
  private broadcastToPhones(event: RelayToClient): number {
    let delivered = 0;
    for (const client of this.streams.values()) {
      if (client.role !== 'PHONE') continue;
      try {
        client.res.write(`data: ${JSON.stringify(event)}\n\n`);
        delivered++;
      } catch {
        /* the stream will be dropped by its own error handler */
      }
    }
    return delivered;
  }

  // ---------------------------------------------------------------------
  // Routing
  // ---------------------------------------------------------------------

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.opts.port}`);
    const send = (status: number, body: unknown): void => {
      if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };

    // Public, unauthenticated endpoints.
    if (req.method === 'GET' && url.pathname === '/api/v1/health') {
      return send(200, {
        ok: true,
        environment: this.opts.core.environment,
        protocolVersion: 1,
        desktopOnline: this.opts.core.isDesktopOnline(),
      });
    }
    // The VAPID public key is public by design: a phone needs it to subscribe.
    if (req.method === 'GET' && url.pathname === '/api/v1/push/key') {
      const webpushProvider = this.opts.push as { getPublicKey?: () => string | undefined };
      const publicKey = webpushProvider.getPublicKey?.();
      return send(publicKey ? 200 : 503, {
        provider: this.opts.push.name,
        publicKey: publicKey ?? null,
        detail: publicKey
          ? 'Subscribe with this VAPID public key. Browsers only allow push from a secure origin.'
          : 'Web Push is NOT CONFIGURED on this relay. Start it with BYAI_PUSH_PROVIDER=webpush.',
      });
    }
    // Browser EventSource stream: credential is the single-use ticket.
    if (req.method === 'GET' && url.pathname === '/api/v1/stream') {
      return this.handleEventSourceStream(req, res, url);
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/pair/claim') {
      return this.handlePairClaim(req, res);
    }
    // Polling fallback for the claiming phone: did the desktop approve?
    // GET so it is side-effect-free; the claim id is the (short-lived) capability.
    if (req.method === 'GET' && url.pathname === '/api/v1/pair/claim-status') {
      const claimId = url.searchParams.get('claimId') ?? '';
      const status = this.opts.pairing.claimStatus(claimId);
      if (status.status === 'UNKNOWN') return send(404, { error: 'unknown or expired claim' });
      if (status.status === 'APPROVED') {
        // Register at first sight of approval so the phone is usable even if
        // it missed the live PAIRING_RESULT event.
        const device = this.opts.core.registerDevice({
          deviceId: status.deviceId,
          role: 'PHONE',
          name: status.name,
          platform: 'Android',
          tokenHash: sha256Hex(status.token),
        });
        this.broadcastDeviceList();
        return send(200, { status: 'APPROVED', deviceId: device.deviceId, token: status.token, name: status.name });
      }
      return send(200, { status: status.status, name: 'name' in status ? status.name : '' });
    }
    // Authenticated transfer-status poll: the desktop sender learns the
    // phone's consent decision. Returns metadata only — never file bytes.
    if (req.method === 'GET' && url.pathname === '/api/v1/transfer-status') {
      const deviceId = req.headers['x-byai-device'] as string | undefined;
      const token = req.headers['x-byai-token'] as string | undefined;
      const dev = deviceId && token ? this.opts.core.authenticate(deviceId, token) : undefined;
      if (!dev) return send(401, { error: 'device credentials required' });
      const transferId = url.searchParams.get('transferId') ?? '';
      const session = this.transfers.get(transferId);
      if (!session) return send(404, { error: 'NOT_FOUND' });
      if (session.fromDeviceId !== dev.deviceId && session.toDeviceId !== dev.deviceId) {
        return send(403, { error: 'UNAUTHORIZED_DEVICE' });
      }
      return send(200, { transferId: session.transferId, status: session.status, bytesReceived: session.bytesReceived, size: session.size });
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/desktop/enroll') {
      return this.handleDesktopEnroll(req, res);
    }

    // Static companion app.
    if (req.method === 'GET' && !url.pathname.startsWith('/api/')) {
      return this.serveStatic(url.pathname, res);
    }

    // Everything below requires an authenticated device.
    const deviceId = req.headers['x-byai-device'] as string | undefined;
    const token = req.headers['x-byai-token'] as string | undefined;
    if (!deviceId || !token) return send(401, { error: 'device credentials required' });
    if (!this.opts.core.allowRequest(deviceId)) {
      this.opts.onSecurityEvent?.({ type: 'RATE_LIMIT', detail: `device ${deviceId} exceeded the rate limit` });
      return send(429, { error: 'rate limit exceeded' });
    }
    const device = this.opts.core.authenticate(deviceId, token);
    if (!device) {
      this.opts.onSecurityEvent?.({ type: 'AUTH_FAILURE', detail: `rejected credentials for ${deviceId}` });
      return send(401, { error: 'unknown device or bad token' });
    }
    if (deviceId !== device.deviceId) return send(403, { error: 'device mismatch' });

    if (req.method === 'POST' && url.pathname === '/api/v1/stream') return this.handleStream(req, res, device);
    if (req.method === 'POST' && url.pathname === '/api/v1/messages') return this.handleMessage(req, res, device);
    if (req.method === 'POST' && url.pathname === '/api/v1/push/subscribe') {
      return this.handlePushSubscribe(req, res, device);
    }
    return send(404, { error: 'not found' });
  }

  /**
   * A paired phone registers its Web Push subscription so the relay can deliver
   * a notification while the companion app is closed. The subscription is the
   * phone's own PushSubscription JSON; nothing secret is involved, and the VAPID
   * private key never leaves the relay.
   */
  private async handlePushSubscribe(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    device: { deviceId: string },
  ): Promise<void> {
    const provider = this.opts.push as {
      name: string;
      registerDevice?: (id: string, token: string) => Promise<void>;
      unregisterDevice?: (id: string) => Promise<void>;
      getStatus?: () => Promise<{ configured: boolean; detail: string }>;
    };
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };

    let parsed: { subscription?: unknown; unsubscribe?: boolean };
    try {
      parsed = (await readJson(req)) as { subscription?: unknown; unsubscribe?: boolean };
    } catch (err) {
      return send(400, { error: err instanceof Error ? err.message : String(err) });
    }

    try {
      if (parsed.unsubscribe) {
        await provider.unregisterDevice?.(device.deviceId);
        return send(200, { ok: true, unsubscribed: true });
      }
      const subscription = parsed.subscription;
      if (typeof subscription !== 'string' || !subscription) {
        return send(400, { error: 'subscription (a PushSubscription JSON string) is required' });
      }
      await provider.registerDevice?.(device.deviceId, subscription);
      const status = await provider.getStatus?.();
      this.opts.log?.(`PUSH subscribed ${device.deviceId} via ${provider.name}. ${status?.detail ?? ''}`);
      return send(200, { ok: true, provider: provider.name, detail: status?.detail ?? '' });
    } catch (err) {
      return send(400, { error: err instanceof Error ? err.message : String(err) });
    }
  }

  /**
   * The live stream for browser EventSource clients (GET). EventSource cannot
   * send headers, so the single-use ticket IS the credential here: it was
   * minted for one specific device, expires in 60 seconds, and is deleted on
   * first use. Device tokens never appear in URLs or logs.
   */
  private async handleEventSourceStream(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
    const ticket = url.searchParams.get('ticket') ?? '';
    const entry = this.tickets.get(ticket);
    if (!entry || entry.expiresAt < Date.now()) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'invalid or expired stream ticket' }));
      return;
    }
    this.tickets.delete(ticket);
    const device = this.opts.core.getDevice(entry.deviceId);
    if (!device) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'device no longer registered' }));
      return;
    }
    return this.establishStream(req, res, device);
  }

  // ---------------------------------------------------------------------
  // Pairing (spec 15-17)
  // ---------------------------------------------------------------------

  private async handlePairClaim(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    const body = await readJson(req);
    const code = typeof body.code === 'string' ? body.code : '';
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 100) : '';
    const platform = typeof body.platform === 'string' ? body.platform.trim().slice(0, 60) : '';
    if (!code || !name || !platform) return send(400, { error: 'code, name and platform are required' });
    // Basic brute-force damping on the public endpoint.
    if (!this.opts.core.allowRequest(`pair:${ipOf(req)}`)) return send(429, { error: 'too many attempts' });

    // Two-stage pairing (spec: the desktop user must confirm the request).
    // Stage 1 consumes the code and opens a PENDING claim; the phone is NOT
    // registered until the desktop user approves it.
    const claim = this.opts.pairing.beginClaim(code, { name, platform });
    if (!claim) {
      this.opts.onSecurityEvent?.({ type: 'PAIRING_REJECTED', detail: 'invalid, expired or reused pairing code' });
      return send(403, { error: 'invalid, expired or already-used pairing code' });
    }
    this.opts.onSecurityEvent?.({ type: 'PAIRING_CLAIMED', detail: `${name} (${platform}) is asking to pair — awaiting desktop confirmation` });
    // Surface the request to the desktop for the NEW DEVICE REQUEST decision.
    this.send(this.opts.core.desktopDevice()?.deviceId ?? '', {
      v: 1,
      type: 'PAIRING_REQUEST',
      request: { claimId: claim.claimId, name, platform, requestedAt: new Date(claim.requestedAt).toISOString(), expiresAt: new Date(claim.expiresAt).toISOString() },
    });
    send(202, {
      ok: true,
      status: 'PENDING_DESKTOP_CONFIRMATION',
      claimId: claim.claimId,
      expiresAt: new Date(claim.expiresAt).toISOString(),
      relayBaseUrl: this.opts.publicBaseUrl ?? '',
      protocolVersion: 1,
    });
  }

  /**
   * Desktop enrollment (development + controlled production).
   *
   * DEVELOPMENT: open enrollment so a user can bootstrap their own LAN relay
   * with one command. PRODUCTION: requires the BYAI_RELAY_ENROLL_SECRET
   * header — enrollment is never anonymous in production.
   */
  private async handleDesktopEnroll(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    if (this.opts.core.environment === 'PRODUCTION') {
      const expected = process.env.BYAI_RELAY_ENROLL_SECRET ?? '';
      const presented = String(req.headers['x-byai-enroll-secret'] ?? '');
      if (!expected || presented !== expected) {
        this.opts.onSecurityEvent?.({ type: 'ENROLL_REJECTED', detail: 'production enrollment without the enrollment secret' });
        return send(403, { ok: false, error: 'enrollment requires the enrollment secret in production' });
      }
    }
    if (!this.opts.core.allowRequest(`enroll:${ipOf(req)}`)) return send(429, { ok: false, error: 'too many attempts' });
    const body = await readJson(req);
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 100) : 'BY AI Desktop';
    const platform = typeof body.platform === 'string' && body.platform.trim() ? body.platform.trim().slice(0, 60) : 'unknown';
    if (this.opts.core.desktopDevice()) {
      return send(409, { ok: false, error: 'a desktop is already enrolled with this relay. Revoke it first to re-enroll.' });
    }
    const token = randomBytes(32).toString('base64url');
    const device = this.opts.core.registerDevice({
      deviceId: `desktop-${sha256Hex(token).slice(0, 16)}`,
      role: 'DESKTOP',
      name,
      platform,
      tokenHash: sha256Hex(token),
    });
    this.opts.onSecurityEvent?.({ type: 'DESKTOP_ENROLLED', detail: `${name} (${platform}) enrolled` });
    send(200, {
      ok: true,
      deviceId: device.deviceId,
      // The ONLY transmission of the desktop token; stored hashed afterwards.
      token,
      relayBaseUrl: this.opts.publicBaseUrl ?? '',
      protocolVersion: 1,
    });
  }

  private broadcastToDesktop(event: RelayToClient): boolean {
    const desktop = this.opts.core.desktopDevice();
    if (!desktop) return false;
    return this.send(desktop.deviceId, event);
  }

  /**
   * The relay owns the device registry, so the desktop is told the truth
   * whenever it changes. Without this the desktop's local list drifts: a phone
   * revoked anywhere else stays "paired" on the desktop forever, and a stale
   * desktop copy can even overwrite the revocation when it next writes state.
   */
  private toTransferView(t: FileTransferRequest): FileTransferRequestView {
    const from = this.opts.core.getDevice(t.fromDeviceId);
    return {
      transferId: t.transferId,
      fromDeviceId: t.fromDeviceId,
      fromDeviceName: from?.name ?? 'Desktop',
      toDeviceId: t.toDeviceId,
      filename: t.filename,
      size: t.size,
      sha256: t.sha256,
      createdAt: t.createdAt,
      expiresAt: t.expiresAt,
      status: t.status,
      reason: t.reason,
      bytesReceived: t.bytesReceived,
    };
  }

  /** Maps FileTransferError codes to HTTP responses without leaking internals. */
  private transferError(
    send: (status: number, body: unknown) => void,
    err: unknown
  ) {
    if (err instanceof FileTransferError) {
      const status = err.code === 'NOT_FOUND' ? 404 : err.code === 'UNAUTHORIZED_DEVICE' || err.code === 'WRONG_DIRECTION' ? 403 : 400;
      return send(status, { ok: false, error: err.code, detail: err.message });
    }
    return send(500, { ok: false, error: 'TRANSFER_INTERNAL', detail: 'Unexpected transfer failure.' });
  }

  private broadcastDeviceList(): void {
    const devices = this.opts.core.listDevices().map((d) => ({
      deviceId: d.deviceId,
      role: d.role,
      name: d.name,
      platform: d.platform,
      online: d.online,
      registeredAt: d.registeredAt,
      lastSeenAt: d.lastSeenAt,
    }));
    this.broadcastToDesktop({ v: 1, type: 'DEVICE_LIST', devices } as unknown as RelayToClient);
  }

  // ---------------------------------------------------------------------
  // Live streams (SSE)
  // ---------------------------------------------------------------------

  private async handleStream(req: http.IncomingMessage, res: http.ServerResponse, device: RelayDevice): Promise<void> {
    const body = await readJson(req);
    const wantTicket = typeof body.ticket === 'string' ? body.ticket : '';
    if (!wantTicket) {
      // Step 1: hand out a single-use, 60s ticket (authenticated POST).
      const ticket = randomBytes(24).toString('hex');
      this.tickets.set(ticket, { deviceId: device.deviceId, expiresAt: Date.now() + TICKET_TTL_MS });
      for (const [key, value] of Array.from(this.tickets.entries())) {
        if (value.expiresAt < Date.now()) this.tickets.delete(key);
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ticket, expiresInMs: TICKET_TTL_MS }));
      return;
    }
    const entry = this.tickets.get(wantTicket);
    if (!entry || entry.expiresAt < Date.now()) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'invalid or expired stream ticket' }));
      return;
    }
    // Single use.
    this.tickets.delete(wantTicket);
    if (entry.deviceId !== device.deviceId) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'ticket belongs to another device' }));
      return;
    }
    return this.establishStream(req, res, device);
  }

  /** Opens the SSE stream and wires up welcome + replay + keepalive. */
  private async establishStream(req: http.IncomingMessage, res: http.ServerResponse, device: RelayDevice): Promise<void> {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const key = `${device.deviceId}:${Date.now()}`;
    let keepAlive: NodeJS.Timeout | null = null;
    const cleanup = (): void => {
      if (keepAlive) clearInterval(keepAlive);
      keepAlive = null;
      if (!this.streams.has(key)) return;
      this.streams.delete(key);
      this.opts.core.markOffline(device.deviceId);
      if (device.role === 'DESKTOP') {
        this.desktopLastSeenAt = device.lastSeenAt;
        // Phones learn about the offline transition per their policy (the
        // desktop publishes PC_OFFLINE notifications itself when it shuts
        // down cleanly; here we only update live status).
        this.broadcastToPhones(this.desktopStatusEvent());
      }
      this.opts.log?.(`stream closed for ${device.deviceId}`);
    };
    const previous = Array.from(this.streams.entries()).find(([, c]) => c.deviceId === device.deviceId);
    if (previous) {
      try {
        previous[1].res.end();
      } catch {
        /* replaced */
      }
      this.streams.delete(previous[0]);
    }
    this.streams.set(key, { deviceId: device.deviceId, role: device.role, res, since: Date.now() });
    device.online = true;
    device.lastSeenAt = new Date().toISOString();

    this.send(device.deviceId, {
      v: 1,
      type: 'WELCOME',
      deviceId: device.deviceId,
      protocolVersion: 1,
      desktopOnline: this.opts.core.isDesktopOnline(),
      environment: this.opts.core.environment,
    });
    // Replay undelivered state (notification history for phones).
    if (device.role === 'PHONE') {
      for (const notification of this.opts.core.listNotifications(30)) {
        this.send(device.deviceId, { v: 1, type: 'NOTIFICATION', notification });
      }
      for (const approval of this.opts.core.pendingApprovals()) {
        this.send(device.deviceId, { v: 1, type: 'APPROVAL_REQUEST', approval });
      }
      this.send(device.deviceId, this.desktopStatusEvent());
    }

    keepAlive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        /* closed */
      }
    }, 15_000);
    res.on('error', cleanup);
    req.on('close', cleanup);
  }

  private desktopStatusEvent(): RelayToClient {
    return {
      v: 1,
      type: 'DESKTOP_STATUS',
      online: this.opts.core.isDesktopOnline(),
      lastSeenAt: this.desktopLastSeenAt,
      statusSummary: this.desktopLastSeenSummary,
    };
  }

  // ---------------------------------------------------------------------
  // Messages
  // ---------------------------------------------------------------------

  private async handleMessage(req: http.IncomingMessage, res: http.ServerResponse, device: RelayDevice): Promise<void> {
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    const raw = await readJson(req);
    const parsed = this.opts.core.validate(raw);
    if ('error' in parsed) return send(400, { error: parsed.error });

    const message = parsed.message as { type: string } & Record<string, unknown>;
    switch (message.type) {
      // -- desktop messages -------------------------------------------------
      case 'HEARTBEAT': {
        if (device.role !== 'DESKTOP') return send(403, { error: 'desktop only' });
        this.desktopLastSeenAt = new Date().toISOString();
        this.desktopLastSeenSummary = message.statusSummary as DesktopStatusSummary | undefined;
        this.broadcastToPhones(this.desktopStatusEvent());
        return send(200, { ok: true });
      }
      case 'NOTIFICATION_PUBLISH': {
        if (device.role !== 'DESKTOP') return send(403, { error: 'desktop only' });
        const notification = message.notification as RelayNotification;
        this.opts.core.addNotification(notification);
        const delivered = this.broadcastToPhones({ v: 1, type: 'NOTIFICATION', notification });
        void this.tryPush(notification, delivered);
        return send(200, { ok: true, liveStreams: delivered });
      }
      case 'APPROVAL_PUBLISH': {
        if (device.role !== 'DESKTOP') return send(403, { error: 'desktop only' });
        const approvals = message.approvals as import('@by-ai-lab/companion').RelayApprovalRequest[];
        this.opts.core.setPendingApprovals(approvals);
        for (const approval of approvals) {
          this.broadcastToPhones({ v: 1, type: 'APPROVAL_REQUEST', approval });
        }
        return send(200, { ok: true });
      }
      case 'COMMAND_RESULT': {
        if (device.role !== 'DESKTOP') return send(403, { error: 'desktop only' });
        const commandId = message.commandId as string;
        this.opts.core.updateCommandStatus(commandId, message.status as import('@by-ai-lab/companion').RemoteCommandStatus, {
          result: message.result,
          error: message.error as string | undefined,
        });
        this.broadcastToPhones({
          v: 1,
          type: 'COMMAND_UPDATE',
          commandId,
          status: message.status as import('@by-ai-lab/companion').RemoteCommandStatus,
          result: message.result,
          error: message.error as string | undefined,
        });
        return send(200, { ok: true });
      }
      case 'CHAT_RESULT': {
        if (device.role !== 'DESKTOP') return send(403, { error: 'desktop only' });
        // Route the reply back to the phone that asked (tracked per messageId).
        const target = this.chatTargets.get(message.messageId as string);
        const ok = target ? this.send(target.phoneId, {
          v: 1,
          type: 'CHAT_RESULT',
          messageId: message.messageId as string,
          text: message.text as string,
          error: message.error as string | undefined,
        }) : false;
        if (target) this.chatTargets.delete(message.messageId as string);
        return ok ? send(200, { ok: true }) : send(202, { ok: false, detail: 'phone not connected' });
      }
    case 'PAIRING_CREATE': {
      if (device.role !== 'DESKTOP') return send(403, { error: 'desktop only' });
      const session = this.opts.pairing.createSession();
      // The desktop reaches this relay over loopback, so it must not print its
      // own localhost URL to the user: a phone on the same network needs the
      // relay's public base URL. The relay is the authority on that address.
      return send(200, {
        ok: true,
        code: session.code,
        expiresAt: session.expiresAt,
        ttlSeconds: session.ttlSeconds,
        relayBaseUrl: this.opts.publicBaseUrl ?? '',
      });
    }
      case 'PAIRING_DECIDE': {
        if (device.role !== 'DESKTOP') return send(403, { error: 'desktop only' });
        const claimId = message.claimId as string;
        const decision = message.decision as 'APPROVE' | 'REJECT';
        const outcome = this.opts.pairing.decideClaim(claimId, decision);
        if (!outcome.ok) {
          this.opts.onSecurityEvent?.({ type: 'PAIRING_DECIDE_FAILED', detail: `${decision} for unknown claim ${claimId}` });
          return send(404, { ok: false, error: outcome.reason ?? 'unknown claim' });
        }
        if (decision === 'APPROVE' && outcome.device) {
          const device = this.opts.core.registerDevice({
            deviceId: outcome.device.deviceId,
            role: 'PHONE',
            name: outcome.device.name,
            platform: outcome.device.platform,
            tokenHash: outcome.device.tokenHash,
          });
          this.opts.onSecurityEvent?.({ type: 'DEVICE_PAIRED', detail: `${device.name} (${device.platform}) paired after desktop confirmation` });
          this.broadcastDeviceList();
        } else {
          this.opts.onSecurityEvent?.({ type: 'PAIRING_REJECTED', detail: `desktop ${decision === 'REJECT' ? 'rejected' : 'could not complete'} claim ${claimId}` });
        }
        // Tell the claiming phone over its live stream (it also has the
        // claim-status polling fallback if the stream is gone).
        this.broadcastToPhones({
          v: 1,
          type: 'PAIRING_RESULT',
          claimId,
          approved: decision === 'APPROVE' && !!outcome.device,
          name: outcome.device?.name ?? '',
        });
        return send(200, { ok: true, approved: decision === 'APPROVE' && !!outcome.device });
      }
      case 'DEVICE_REVOKE': {
        if (device.role !== 'DESKTOP') return send(403, { error: 'desktop only' });
        const target = message.deviceId as string;
        if (target === device.deviceId) return send(400, { error: 'the desktop cannot revoke itself' });
    const existed = this.opts.core.revokeDevice(target);
    this.dropStream(target);
    this.opts.onSecurityEvent?.({ type: 'DEVICE_REVOKED', detail: `${target} revoked` });
    this.broadcastDeviceList();
    return send(200, { ok: existed });
      }

      // -- phone messages ----------------------------------------------------
      case 'COMMAND_REQUEST': {
        if (device.role !== 'PHONE') return send(403, { error: 'phone only' });
        const desktop = this.opts.core.desktopDevice();
        const target = message.targetDeviceId as string;
        if (!desktop || desktop.deviceId !== target) {
          return send(200, {
            v: 1,
            type: 'COMMAND_REJECTED',
            commandId: message.commandId as string,
            reason: !desktop ? 'NO_DESKTOP_PAIRED' : 'TARGET_DEVICE_NOT_PAIRED',
          });
        }
        const stored = this.opts.core.trackCommand({
          commandId: message.commandId as string,
          fromDeviceId: device.deviceId,
          targetDeviceId: target,
          command: message.command as string,
          parameters: message.parameters as Record<string, unknown>,
          status: desktop.online ? 'SENT' : 'QUEUED',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
        const delivered = desktop.online
          ? this.send(desktop.deviceId, {
              v: 1,
              type: 'COMMAND_INCOMING',
              command: {
                commandId: stored.commandId,
                fromDeviceId: device.deviceId,
                fromDeviceName: device.name,
                command: stored.command,
                parameters: stored.parameters,
                createdAt: stored.createdAt,
              } satisfies RelayCommandRequest,
            })
          : false;
        this.broadcastToPhones({
          v: 1,
          type: 'COMMAND_ACCEPTED',
          commandId: stored.commandId,
          status: stored.status,
        });
        return send(200, { ok: true, status: stored.status, delivered });
      }
      case 'APPROVAL_DECISION': {
        if (device.role !== 'PHONE') return send(403, { error: 'phone only' });
        const approvalId = message.approvalId as string;
        const decision = message.decision as 'APPROVE' | 'REJECT';
        const desktop = this.opts.core.desktopDevice();
        const delivered = desktop?.online ? this.send(desktop.deviceId, { v: 1, type: 'APPROVAL_DECISION', approvalId, decision }) : false;
        // Remove the approval from the pending snapshot so other phones see it resolved.
        this.opts.core.setPendingApprovals(this.opts.core.pendingApprovals().filter((a) => a.approvalId !== approvalId));
        this.broadcastToPhones({ v: 1, type: 'APPROVAL_RESULT', approvalId, decision, delivered });
        return send(200, { ok: true, delivered });
      }
      // -- secure file transfer ------------------------------------------------
      case 'FILE_TRANSFER_OFFER': {
        // Desktop only: offers a single, explicitly-selected file to a paired phone.
        if (device.role !== 'DESKTOP') return send(403, { error: 'desktop only' });
        try {
          const session = this.transfers.request({
            fromDeviceId: device.deviceId,
            toDeviceId: message.toDeviceId as string,
            filename: message.filename as string,
            size: message.size as number,
            sha256: message.sha256 as string,
            isDeviceEnrolled: (id) => this.opts.core.getDevice(id) !== undefined,
          });
          this.opts.onSecurityEvent?.({
            type: 'FILE_TRANSFER_REQUESTED',
            detail: `${device.name} offered ${session.filename} (${session.size} bytes) — awaiting phone consent`,
          });
          const pushed = this.send(session.toDeviceId, { v: 1, type: 'FILE_TRANSFER_REQUEST', transfer: this.toTransferView(session) });
          return send(200, { ok: true, transferId: session.transferId, status: session.status, pushed });
        } catch (err) {
          return this.transferError(send, err);
        }
      }
      case 'FILE_TRANSFER_CHUNK': {
        if (device.role !== 'DESKTOP') return send(403, { error: 'desktop only' });
        try {
          this.transfers.beginChunks(message.transferId as string, device.deviceId);
          const { done } = this.transfers.acceptChunk(message.transferId as string, device.deviceId, message.dataB64 as string);
          const session = this.transfers.get(message.transferId as string);
          // Stream the chunk onward to the phone (relay never stores contents).
          this.send(session?.toDeviceId ?? '', {
            v: 1,
            type: 'FILE_TRANSFER_DATA',
            transferId: message.transferId as string,
            seq: message.seq as number,
            dataB64: message.dataB64 as string,
          });
          this.send(session?.toDeviceId ?? '', {
            v: 1,
            type: 'FILE_TRANSFER_PROGRESS',
            transferId: message.transferId as string,
            bytesReceived: session?.bytesReceived ?? 0,
            size: session?.size ?? 0,
          });
          return send(200, { ok: true, done });
        } catch (err) {
          return this.transferError(send, err);
        }
      }
      case 'FILE_TRANSFER_COMPLETE': {
        if (device.role !== 'DESKTOP') return send(403, { error: 'desktop only' });
        try {
          const session = this.transfers.complete(message.transferId as string, device.deviceId);
          this.opts.onSecurityEvent?.({ type: 'FILE_TRANSFER_COMPLETED', detail: `${session.filename} (${session.size} bytes) verified by checksum` });
          this.send(session.toDeviceId, { v: 1, type: 'FILE_TRANSFER_RESULT', transferId: session.transferId, status: session.status });
          return send(200, { ok: true, status: session.status });
        } catch (err) {
          return this.transferError(send, err);
        }
      }
      case 'FILE_TRANSFER_CANCEL': {
        if (device.role !== 'DESKTOP') return send(403, { error: 'desktop only' });
        try {
          const session = this.transfers.cancel(message.transferId as string, device.deviceId);
          return send(200, { ok: true, status: session.status });
        } catch (err) {
          return this.transferError(send, err);
        }
      }
      case 'FILE_TRANSFER_DECIDE': {
        // Phone only: explicit consent for an offered transfer.
        if (device.role !== 'PHONE') return send(403, { error: 'phone only' });
        try {
          const session = this.transfers.decide(message.transferId as string, device.deviceId, message.decision as 'APPROVE' | 'REJECT');
          this.opts.onSecurityEvent?.({
            type: session.status === 'APPROVED' ? 'FILE_TRANSFER_APPROVED' : 'FILE_TRANSFER_REJECTED',
            detail: `${device.name} ${session.status.toLowerCase()} transfer of ${session.filename}`,
          });
          return send(200, { ok: true, status: session.status });
        } catch (err) {
          return this.transferError(send, err);
        }
      }
      case 'CHAT_MESSAGE': {
        if (device.role !== 'PHONE') return send(403, { error: 'phone only' });
        const desktop = this.opts.core.desktopDevice();
        if (!desktop?.online) return send(200, { ok: false, detail: 'PC_OFFLINE' });
        this.chatTargets.set(message.messageId as string, { phoneId: device.deviceId, expiresAt: Date.now() + 10 * 60 * 1000 });
        this.sweepChatTargets();
        const ok = this.send(desktop.deviceId, {
          v: 1,
          type: 'CHAT_INCOMING',
          messageId: message.messageId as string,
          fromDeviceName: device.name,
          text: message.text as string,
        });
        return ok ? send(200, { ok: true }) : send(202, { ok: false, detail: 'PC_OFFLINE' });
      }
      case 'SYNC_REQUEST': {
        return send(200, {
          v: 1,
          type: 'SYNC_RESPONSE',
          desktopOnline: this.opts.core.isDesktopOnline(),
          desktopLastSeenAt: this.desktopLastSeenAt,
          statusSummary: this.desktopLastSeenSummary,
          notifications: this.opts.core.listNotifications(30),
          pendingApprovals: this.opts.core.pendingApprovals(),
          // Lets the desktop reconcile its copy whenever it reconnects.
          devices: this.opts.core.listDevices().map((d) => ({
            deviceId: d.deviceId,
            role: d.role,
            name: d.name,
            platform: d.platform,
            online: d.online,
            registeredAt: d.registeredAt,
            lastSeenAt: d.lastSeenAt,
          })),
        });
      }
      case 'NOTIFICATIONS_ACK': {
        const removed = this.opts.core.ackNotifications(message.ids as string[]);
        return send(200, { ok: true, removed });
      }
    case 'SUBSCRIBE':
      // A (re)connecting desktop is told the truth immediately, so it cannot
      // come back holding a stale device list after a revoke it never saw.
      if (device.role === 'DESKTOP') this.broadcastDeviceList();
      return send(200, { ok: true });
    case 'BYE':
      return send(200, { ok: true });
      case 'PING':
        return send(200, { v: 1, type: 'PONG' });
      default:
        return send(400, { error: `message type ${message.type} not accepted from a ${device.role}` });
    }
  }

  private async tryPush(notification: RelayNotification, liveStreams: number): Promise<void> {
    for (const device of this.opts.core.listDevices().filter((d) => d.role === 'PHONE')) {
      try {
        const result = await this.opts.push.sendNotification(device.deviceId, notification);
        if (liveStreams === 0 && !result.delivered) {
          this.opts.log?.(`push not delivered for ${notification.id}: ${result.detail}`);
        }
      } catch {
        /* provider errors must never break the relay */
      }
    }
  }

  // ---------------------------------------------------------------------
  // Static companion app
  // ---------------------------------------------------------------------

  private serveStatic(pathname: string, res: http.ServerResponse): void {
    const root = this.opts.publicDir ?? path.join(__dirname, '..', 'public');
    const rel = pathname === '/' ? '/index.html' : pathname;
    const resolved = path.normalize(path.join(root, rel));
    if (!resolved.startsWith(path.normalize(root))) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('forbidden');
      return;
    }
    fs.readFile(resolved, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(resolved).toLowerCase()] ?? 'application/octet-stream' });
      res.end(data);
    });
  }
}

async function readJson(req: http.IncomingMessage, maxBytes = 256 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? (JSON.parse(text) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
    req.on('error', reject);
  });
}

function ipOf(req: http.IncomingMessage): string {
  return req.socket.remoteAddress ?? 'unknown';
}

export { sha256Hex };
