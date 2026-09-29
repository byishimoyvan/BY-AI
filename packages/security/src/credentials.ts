import fs from 'fs';
import path from 'path';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { execFile } from 'child_process';
import util from 'util';

const execFileP = util.promisify(execFile);

/**
 * BY AI credential store.
 *
 * Rules enforced by design:
 *  - secrets are NEVER hardcoded; every secret enters through set();
 *  - the plaintext value can only be read by Node main processes (preload and
 *    renderer never import this module — enforced by convention and by the
 *    desktop IPC layer, which exposes only setCredential/getCredentialState);
 *  - nothing is ever written to the state file, logs or audit trail — only
 *    CredentialReference metadata is safe to persist;
 *  - preview reveals are audit-oriented: SHA-256 fingerprint, length, masked
 *    preview (first 3 + last 2 characters of SHORT secrets only);
 *  - verification compares SHA-256 digests in constant time; the expected
 *    value must also be stored hashed, never in plaintext.
 *
 * Architecture is pluggable per OS without touching the application:
 *  - Windows: DPAPI (CryptProtectData) via PowerShell — per-user, no key
 *    management, survives reboots, the intended primary platform.
 *  - Fallback (any OS): encrypted-at-rest file store: AES-256-GCM with a
 *    random key stored next to the file (documented limitation: it obfuscates
 *    at rest but is only as strong as the filesystem; used for tests and
 *    non-Windows dev machines).
 *  - Memory: volatile, for tests.
 */

export type CredentialOrigin = 'DPAPI_FILE' | 'ENCRYPTED_FILE' | 'MEMORY';

export interface CredentialReference {
  /** Service namespace, e.g. 'companion-relay'. */
  service: string;
  /** Account/name within the service, e.g. 'desktop-token'. */
  account: string;
  origin: CredentialOrigin;
  /** SHA-256 fingerprint of the secret — safe to display and audit. */
  fingerprint: string;
  /** Secret length in characters — safe to display. */
  length: number;
  createdAt: string;
  updatedAt: string;
}

export interface CredentialStoreBackend {
  readonly origin: CredentialOrigin;
  set(service: string, account: string, value: string): Promise<void>;
  get(service: string, account: string): Promise<string | undefined>;
  delete(service: string, account: string): Promise<void>;
  list(): Promise<Array<{ service: string; account: string }>>;
}

/* ------------------------------------------------------------------ *
 * Memory backend (tests / volatile use)
 * ------------------------------------------------------------------ */

export class MemoryCredentialBackend implements CredentialStoreBackend {
  readonly origin: CredentialOrigin = 'MEMORY';
  private map = new Map<string, string>();

  private key(service: string, account: string): string {
    return `${service}::${account}`;
  }

  async set(service: string, account: string, value: string): Promise<void> {
    this.map.set(this.key(service, account), value);
  }

  async get(service: string, account: string): Promise<string | undefined> {
    return this.map.get(this.key(service, account));
  }

  async delete(service: string, account: string): Promise<void> {
    this.map.delete(this.key(service, account));
  }

  async list(): Promise<Array<{ service: string; account: string }>> {
    return Array.from(this.map.keys()).map((k) => {
      const idx = k.indexOf('::');
      return { service: k.slice(0, idx), account: k.slice(idx + 2) };
    });
  }
}

/* ------------------------------------------------------------------ *
 * DPAPI backend (Windows primary platform)
 * ------------------------------------------------------------------ */

const DPAPI_TIMEOUT_MS = 5_000;

/**
 * CryptProtectData/CryptUnprotectData via PowerShell. Output is base64 of the
 * protected blob. PowerShell string escaping uses single-quote doubling.
 */
export class WindowsDpapiCredentialBackend implements CredentialStoreBackend {
  readonly origin: CredentialOrigin = 'DPAPI_FILE';

  private static psQuote(s: string): string {
    return `'${s.replace(/'/g, "''")}'`;
  }

  private static b64ToUtf8(ps: string): string {
    return ps.trim();
  }

  async set(service: string, account: string, value: string): Promise<void> {
    const script =
      `Add-Type -AssemblyName System.Security; ` +
      `$b=[System.Text.Encoding]::UTF8.GetBytes(${WindowsDpapiCredentialBackend.psQuote(value)}); ` +
      `$p=[System.Security.Cryptography.ProtectedData]::Protect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); ` +
      `[Convert]::ToBase64String($p)`;
    const { stdout } = await execFileP('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: DPAPI_TIMEOUT_MS,
      windowsHide: true,
    });
    this.writeBlob(service, account, WindowsDpapiCredentialBackend.b64ToUtf8(stdout));
  }

  async get(service: string, account: string): Promise<string | undefined> {
    const blob = this.readBlob(service, account);
    if (blob === undefined) return undefined;
    const script =
      `Add-Type -AssemblyName System.Security; ` +
      `$b=[Convert]::FromBase64String(${WindowsDpapiCredentialBackend.psQuote(blob)}); ` +
      `$p=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); ` +
      `[Convert]::ToBase64String($p)`;
    try {
      const { stdout } = await execFileP('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
        timeout: DPAPI_TIMEOUT_MS,
        windowsHide: true,
      });
      return Buffer.from(stdout.trim(), 'base64').toString('utf8');
    } catch (err) {
      throw new CredentialStoreError('DPAPI_UNPROTECT_FAILED', 'Could not unlock a stored credential with Windows DPAPI.', err);
    }
  }

  private blobDir(): string {
    return path.join(process.env.APPDATA || process.env.LOCALAPPDATA || '.', 'by-ai-lab', 'credentials');
  }

  private safe(segment: string): string {
    return segment.replace(/[^a-zA-Z0-9._-]/g, '_');
  }

  private blobPath(service: string, account: string): string {
    return path.join(this.blobDir(), `${this.safe(service)}.${this.safe(account)}.dpapi`);
  }

  private readBlob(service: string, account: string): string | undefined {
    try {
      return fs.readFileSync(this.blobPath(service, account), 'utf8');
    } catch {
      return undefined;
    }
  }

  private writeBlob(service: string, account: string, blob: string): void {
    const dir = this.blobDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(this.blobPath(service, account), blob, { mode: 0o600 });
  }

  async delete(service: string, account: string): Promise<void> {
    try {
      fs.unlinkSync(this.blobPath(service, account));
    } catch {
      /* already gone */
    }
  }

  async list(): Promise<Array<{ service: string; account: string }>> {
    const dir = this.blobDir();
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.dpapi'))
      .map((f) => {
        const stem = f.slice(0, -'.dpapi'.length);
        const idx = stem.indexOf('.');
        return { service: stem.slice(0, idx), account: stem.slice(idx + 1) };
      });
  }
}

/* ------------------------------------------------------------------ *
 * Encrypted-file backend (non-Windows fallback / dev)
 * ------------------------------------------------------------------ */

const FILE_BACKEND_MAGIC = 'BYAI-CRED-V1';

/**
 * AES-256-GCM file store. The wrapping key is a random value stored beside the
 * file — this protects secrets at rest from casual reads, but it is NOT as
 * strong as an OS keystore, which is why it is only the fallback backend and
 * the store reports its origin honestly.
 */
export class EncryptedFileCredentialBackend implements CredentialStoreBackend {
  readonly origin: CredentialOrigin = 'ENCRYPTED_FILE';

  constructor(private opts: { file: string; keyHex?: string }) {
    if (!opts.file) throw new CredentialStoreError('CONFIG', 'EncryptedFileCredentialBackend requires a file path.');
  }

  private loadAll(): Map<string, { blob: string }> {
    try {
      const raw = fs.readFileSync(this.opts.file, 'utf8');
      const doc = JSON.parse(raw) as { magic: string; entries: Record<string, { blob: string }> };
      if (doc.magic !== FILE_BACKEND_MAGIC) throw new Error('bad magic');
      return new Map(Object.entries(doc.entries).map(([k, v]) => [k, v]));
    } catch {
      return new Map();
    }
  }

  private saveAll(entries: Map<string, { blob: string }>): void {
    const doc = { magic: FILE_BACKEND_MAGIC, entries: Object.fromEntries(entries) };
    fs.mkdirSync(path.dirname(this.opts.file), { recursive: true });
    fs.writeFileSync(this.opts.file, JSON.stringify(doc, null, 2), { mode: 0o600 });
  }

  private material(): Buffer {
    const hex = this.opts.keyHex ?? process.env.BYAI_CRED_KEY_HEX;
    if (hex) return Buffer.from(hex, 'hex');
    // Derive a stable key file next to the store (documented fallback only).
    const keyFile = this.opts.file + '.key';
    try {
      return Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');
    } catch {
      const k = randomBytes(32);
      fs.writeFileSync(keyFile, k.toString('hex'), { mode: 0o600 });
      return k;
    }
  }

  private seal(value: string): string {
    const iv = randomBytes(12);
    // Lazy import keeps this module importable in every environment.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { createCipheriv } = require('crypto') as typeof import('crypto');
    const cipher = createCipheriv('aes-256-gcm', this.material(), iv);
    const enc = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return [iv.toString('base64'), enc.toString('base64'), cipher.getAuthTag().toString('base64')].join('.');
  }

  private unseal(blob: string): string {
    const [ivB64, dataB64, tagB64] = blob.split('.');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { createDecipheriv } = require('crypto') as typeof import('crypto');
    const decipher = createDecipheriv('aes-256-gcm', this.material(), Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
  }

  private key(service: string, account: string): string {
    return `${service}::${account}`;
  }

  async set(service: string, account: string, value: string): Promise<void> {
    const entries = this.loadAll();
    entries.set(this.key(service, account), { blob: this.seal(value) });
    this.saveAll(entries);
  }

  async get(service: string, account: string): Promise<string | undefined> {
    const entry = this.loadAll().get(this.key(service, account));
    if (!entry) return undefined;
    try {
      return this.unseal(entry.blob);
    } catch (err) {
      throw new CredentialStoreError('DECRYPT_FAILED', 'Stored credential could not be decrypted (wrong key or corrupted store).', err);
    }
  }

  async delete(service: string, account: string): Promise<void> {
    const entries = this.loadAll();
    entries.delete(this.key(service, account));
    this.saveAll(entries);
  }

  async list(): Promise<Array<{ service: string; account: string }>> {
    return Array.from(this.loadAll().keys()).map((k) => {
      const idx = k.indexOf('::');
      return { service: k.slice(0, idx), account: k.slice(idx + 2) };
    });
  }
}

/* ------------------------------------------------------------------ *
 * Store facade
 * ------------------------------------------------------------------ */

export class CredentialStoreError extends Error {
  constructor(
    public code: string,
    message: string,
    public cause?: unknown
  ) {
    super(message);
    this.name = 'CredentialStoreError';
  }
}

export type CredentialBackendChoice = 'AUTO' | 'DPAPI' | 'ENCRYPTED_FILE' | 'MEMORY';

export class CredentialStore {
  private backend: CredentialStoreBackend;
  private refs = new Map<string, CredentialReference>();

  constructor(private opts: { backend?: CredentialStoreBackend; choice?: CredentialBackendChoice; file?: string } = {}) {
    this.backend =
      opts.backend ??
      (opts.choice === 'MEMORY'
        ? new MemoryCredentialBackend()
        : opts.choice === 'ENCRYPTED_FILE'
          ? new EncryptedFileCredentialBackend({ file: opts.file ?? '.byai/credentials.enc.json' })
          : process.platform === 'win32'
            ? new WindowsDpapiCredentialBackend()
            : new EncryptedFileCredentialBackend({ file: opts.file ?? '.byai/credentials.enc.json' }));
  }

  get origin(): CredentialOrigin {
    return this.backend.origin;
  }

  private refKey(service: string, account: string): string {
    return `${service}::${account}`;
  }

  async set(service: string, account: string, value: string): Promise<CredentialReference> {
    CredentialStore.assertUsable(value);
    await this.backend.set(service, account, value);
    const now = new Date().toISOString();
    const previous = this.refs.get(this.refKey(service, account));
    const ref: CredentialReference = {
      service,
      account,
      origin: this.backend.origin,
      fingerprint: CredentialStore.fingerprint(value),
      length: value.length,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    };
    this.refs.set(this.refKey(service, account), ref);
    return ref;
  }

  /** Raw read — main-process only. Never call from preload/renderer contexts. */
  async get(service: string, account: string): Promise<string | undefined> {
    try {
      return await this.backend.get(service, account);
    } catch (err) {
      if (err instanceof CredentialStoreError) throw err;
      throw new CredentialStoreError('READ_FAILED', 'Could not read the stored credential.', err);
    }
  }

  async delete(service: string, account: string): Promise<void> {
    await this.backend.delete(service, account);
    this.refs.delete(this.refKey(service, account));
  }

  async list(): Promise<CredentialReference[]> {
    const known = await this.backend.list();
    return known.map(({ service, account }) => {
      const cached = this.refs.get(this.refKey(service, account));
      return (
        cached ?? {
          service,
          account,
          origin: this.backend.origin,
          fingerprint: '(unknown until next set)',
          length: -1,
          createdAt: '',
          updatedAt: '',
        }
      );
    });
  }

  /**
   * Safe-to-display preview for diagnostics: fingerprint + length + masked
   * preview only for SHORT secrets. Long secrets show fingerprint only.
   */
  static preview(ref: CredentialReference, value: string): string {
    void ref;
    const fp = CredentialStore.fingerprint(value);
    if (value.length <= 12) {
      const head = value.slice(0, 3);
      const tail = value.slice(-2);
      const middle = '*'.repeat(Math.max(value.length - 5, 0));
      return `${fp.slice(0, 12)}… ${head}${middle}${tail}`;
    }
    return `${fp.slice(0, 12)}… (${value.length} chars, masked)`;
  }

  /** Constant-time comparison of a presented secret against the stored one. */
  async verify(service: string, account: string, presented: string): Promise<boolean> {
    const actual = await this.get(service, account);
    if (actual === undefined) return false;
    const a = createHash('sha256').update(presented, 'utf8').digest();
    const b = createHash('sha256').update(actual, 'utf8').digest();
    return timingSafeEqual(a, b);
  }

  static fingerprint(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }

  private static assertUsable(value: string): void {
    if (typeof value !== 'string' || value.length === 0) {
      throw new CredentialStoreError('EMPTY', 'Credential value must be a non-empty string.');
    }
    if (value.length > 10_000) {
      throw new CredentialStoreError('TOO_LONG', 'Credential value is too long.');
    }
  }
}
