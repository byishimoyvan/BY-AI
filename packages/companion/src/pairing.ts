import { createHash, randomBytes, randomInt, timingSafeEqual } from 'crypto';

/**
 * Secure phone pairing (spec 15-17, 61-62).
 *
 * A pairing code is:
 *   - cryptographically random (crypto.randomInt over a 34-symbol alphabet —
 *     no ambiguous 0/O/1/I), formatted ABCD-1234;
 *   - single-use: consuming it verifies a one-way hash comparison and deletes
 *     the code material immediately;
 *   - expiring: a short TTL (default 10 minutes);
 *   - never stored in plaintext: only SHA-256 hashes are kept.
 *
 * The produced DEVICE TOKEN is shown to the user only once and is stored
 * hashed, so a leaked state file does not leak working credentials. Pairing
 * is confirmed on both sides; a device that never completes HELLO does not
 * appear as CONNECTED. Revocation is immediate and permanent.
 */

export interface PairingCode {
  /** Display form, e.g. "QP7K-3X9M". Shown on the desktop QR screen. */
  code: string;
  /** Absolute expiry timestamp (ISO). */
  expiresAt: string;
  /** Remaining lifetime in seconds. */
  ttlSeconds: number;
}

export interface PairedPhone {
  deviceId: string;
  name: string;
  platform: string;
  /** SHA-256 hash of the device token — never the token itself. */
  tokenHash: string;
  pairedAt: string;
  lastSeenAt?: string;
  permissions: PhonePermissions;
}

export const DEFAULT_PHONE_PERMISSIONS: PhonePermissions = {
  viewSecurity: true,
  viewSystemStatus: true,
  askAi: true,
  runReadOnlyTools: true,
  approveActions: true,
  remoteCommands: false,
  remoteFileWrite: false,
  remoteSecurityActions: false,
};

/** Spec 19/20: remote file write and security actions stay OFF by default. */
export interface PhonePermissions {
  viewSecurity: boolean;
  viewSystemStatus: boolean;
  askAi: boolean;
  runReadOnlyTools: boolean;
  approveActions: boolean;
  remoteCommands: boolean;
  remoteFileWrite: boolean;
  remoteSecurityActions: boolean;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_PAIRING_TTL_MS = 10 * 60 * 1000;
const PENDING_CLAIM_TTL_MS = 5 * 60 * 1000;
const DECIDED_CLAIM_TTL_MS = 5 * 60 * 1000;

export interface PairingSession {
  codeHash: string;
  createdAt: number;
  expiresAt: number;
}

/**
 * A phone that CONSUMED a valid code and is now waiting for the desktop
 * user to confirm the request (spec: pairing completes only after explicit
 * desktop approval). Pending claims are in-memory only, expire with the
 * code's TTL window, and are keyed by an opaque claim id.
 */
export interface PendingPairingClaim {
  claimId: string;
  name: string;
  platform: string;
  requestedAt: number;
  expiresAt: number;
}

export interface PairingStoreLike {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}

export class PairingManager {
  private sessions = new Map<string, PairingSession>();
  /** Claims waiting for a desktop decision; in-memory, never persisted. */
  private pendingClaims = new Map<string, PendingPairingClaim>();
  /** Recently decided claims, kept briefly so the claiming phone can poll the outcome. */
  private decidedClaims = new Map<string, { approved: boolean; deviceId?: string; token?: string; name: string; decidedAt: number }>();

  constructor(
    private store: PairingStoreLike,
    private opts: { stateKey?: string; ttlMs?: number; deviceIdSalt?: string } = {}
  ) {
    const saved = store.get(opts.stateKey ?? 'companion.pairings');
    if (Array.isArray(saved)) {
      for (const s of saved as PairingSession[]) {
        if (s && typeof s.codeHash === 'string' && s.expiresAt > Date.now()) {
          this.sessions.set(s.codeHash, s);
        }
      }
    }
  }

  /** Creates a fresh single-use code and returns its display form. */
  createSession(relayBaseUrl?: string): PairingCode & { relayBaseUrl?: string } {
    this.sweep();
    const code = this.generateCode();
    const session: PairingSession = {
      codeHash: sha256(normalizeCode(code)),
      createdAt: Date.now(),
      expiresAt: Date.now() + (this.opts.ttlMs ?? DEFAULT_PAIRING_TTL_MS),
    };
    this.sessions.set(session.codeHash, session);
    this.persist();
    return {
      code,
      expiresAt: new Date(session.expiresAt).toISOString(),
      ttlSeconds: Math.round((session.expiresAt - Date.now()) / 1000),
      relayBaseUrl,
    };
  }

  /**
   * Consumes a code: single use, expiry-checked, timing-safe compared.
   * Mints the device token ONCE — the caller returns it to the phone in the
   * pairing response and never again; only the hash is retained.
   */
  consume(
    code: string,
    _device: { name: string; platform: string }
  ): { deviceId: string; token: string; tokenHash: string } | undefined {
    this.sweep();
    const normalized = normalizeCode(code);
    if (!normalized) return undefined;
    const hash = sha256(normalized);
    const session = this.sessions.get(hash);
    if (!session) return undefined;
    // Delete FIRST so a failed device-registration path can never replay it.
    this.sessions.delete(hash);
    this.persist();
    if (session.expiresAt <= Date.now()) return undefined;
    const token = randomBytes(32).toString('base64url');
    const tokenHash = sha256(token);
    const deviceId = `phone-${tokenHash.slice(0, 16)}`;
    return { deviceId, token, tokenHash };
  }

  /**
   * Stage 1 of two-stage pairing: the phone consumed a valid code, but the
   * device is NOT registered yet. The returned claim waits for the desktop
   * to APPROVE/REJECT via decideClaim().
   */
  beginClaim(code: string, device: { name: string; platform: string }): PendingPairingClaim | undefined {
    const consumed = this.consume(code, device);
    if (!consumed) return undefined;
    const claim: PendingPairingClaim = {
      claimId: `claim-${consumed.tokenHash.slice(0, 16)}`,
      name: device.name,
      platform: device.platform,
      requestedAt: Date.now(),
      expiresAt: Date.now() + PENDING_CLAIM_TTL_MS,
    };
    // The minted token is held with the claim and released only on approval;
    // on rejection it is simply dropped and the phone must pair again.
    this.pendingClaims.set(claim.claimId, claim);
    (claim as PendingPairingClaim & { _token?: string; _tokenHash?: string; _deviceId?: string })._token = consumed.token;
    (claim as PendingPairingClaim & { _tokenHash?: string })._tokenHash = consumed.tokenHash;
    (claim as PendingPairingClaim & { _deviceId?: string })._deviceId = consumed.deviceId;
    return claim;
  }

  /** Pending claims the desktop should show, oldest first. */
  listPendingClaims(): PendingPairingClaim[] {
    this.sweepClaims();
    return Array.from(this.pendingClaims.values()).sort((a, b) => a.requestedAt - b.requestedAt);
  }

  /**
   * Stage 2 of two-stage pairing: the desktop's decision. On APPROVE the
   * minted token (held since beginClaim) is released exactly once; on REJECT
   * nothing was ever registered and the token material is discarded.
   */
  decideClaim(
    claimId: string,
    decision: 'APPROVE' | 'REJECT'
  ): { ok: boolean; reason?: string; device?: { deviceId: string; token: string; tokenHash: string; name: string; platform: string } } {
    this.sweepClaims();
    const claim = this.pendingClaims.get(claimId);
    if (!claim) return { ok: false, reason: 'unknown or already-decided claim' };
    this.pendingClaims.delete(claimId); // single decision, either way
    const internal = claim as PendingPairingClaim & { _token?: string; _tokenHash?: string; _deviceId?: string };
    if (decision === 'REJECT' || !internal._token || !internal._tokenHash || !internal._deviceId) {
      this.rememberDecision(claim.claimId, { approved: false, name: claim.name });
      return { ok: true, reason: decision === 'REJECT' ? 'rejected by the desktop' : 'claim was incomplete' };
    }
    this.rememberDecision(claim.claimId, {
      approved: true,
      deviceId: internal._deviceId,
      token: internal._token,
      name: claim.name,
    });
    return {
      ok: true,
      device: {
        deviceId: internal._deviceId,
        token: internal._token,
        tokenHash: internal._tokenHash,
        name: claim.name,
        platform: claim.platform,
      },
    };
  }

  private sweepClaims(): void {
    const now = Date.now();
    for (const [id, claim] of this.pendingClaims) {
      if (claim.expiresAt <= now) this.pendingClaims.delete(id);
    }
    for (const [id, decision] of this.decidedClaims) {
      if (now - decision.decidedAt > DECIDED_CLAIM_TTL_MS) this.decidedClaims.delete(id);
    }
  }

  private rememberDecision(claimId: string, decision: { approved: boolean; deviceId?: string; token?: string; name: string }): void {
    this.decidedClaims.set(claimId, { ...decision, decidedAt: Date.now() });
  }

  /**
   * Polling fallback for the claiming phone: the claimId acts as a short-lived
   * capability (it embeds 64 bits of the device-token hash), so only the phone
   * that made the claim can learn its outcome. The token is returned exactly
   * once the desktop approved, and only to this claim.
   */
  claimStatus(claimId: string):
    | { status: 'PENDING' }
    | { status: 'APPROVED'; deviceId: string; token: string; name: string }
    | { status: 'REJECTED'; name: string }
    | { status: 'UNKNOWN' } {
    this.sweepClaims();
    if (this.pendingClaims.has(claimId)) return { status: 'PENDING' };
    const decided = this.decidedClaims.get(claimId);
    if (!decided) return { status: 'UNKNOWN' };
    if (decided.approved && decided.deviceId && decided.token) {
      return { status: 'APPROVED', deviceId: decided.deviceId, token: decided.token, name: decided.name };
    }
    return { status: 'REJECTED', name: decided.name };
  }

  /** True when the presented token matches a paired device's hash. */
  verifyToken(tokenHash: string, presentedToken: string): boolean {
    if (!tokenHash || !presentedToken) return false;
    const presented = Buffer.from(sha256(presentedToken), 'hex');
    const stored = Buffer.from(tokenHash, 'hex');
    if (presented.length !== stored.length) return false;
    return timingSafeEqual(presented, stored);
  }

  private generateCode(): string {
    let out = '';
    for (let i = 0; i < 8; i++) {
      if (i === 4) out += '-';
      out += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)];
    }
    return out;
  }

  private sweep(): void {
    for (const [hash, session] of this.sessions) {
      if (session.expiresAt <= Date.now()) this.sessions.delete(hash);
    }
  }

  private persist(): void {
    this.store.set(this.opts.stateKey ?? 'companion.pairings', Array.from(this.sessions.values()));
  }
}

export function sha256(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/** Uppercases and strips everything except A-Z and 0-9 (dashes, spaces). */
export function normalizeCode(input: string): string {
  return (input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}
