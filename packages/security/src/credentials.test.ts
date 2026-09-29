import { describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  CredentialStore,
  CredentialStoreError,
  EncryptedFileCredentialBackend,
  MemoryCredentialBackend,
  WindowsDpapiCredentialBackend,
} from './credentials';

describe('CredentialStore (memory backend)', () => {
  it('stores and returns a secret without exposing it in metadata', async () => {
    const store = new CredentialStore({ backend: new MemoryCredentialBackend() });
    const ref = await store.set('companion-relay', 'desktop-token', 'super-secret-token-value');
    expect(ref.fingerprint).toHaveLength(64);
    expect(ref.length).toBe('super-secret-token-value'.length);
    expect(JSON.stringify(ref)).not.toContain('super-secret');
    expect(await store.get('companion-relay', 'desktop-token')).toBe('super-secret-token-value');
  });

  it('returns undefined for unknown credentials and false for wrong verification', async () => {
    const store = new CredentialStore({ backend: new MemoryCredentialBackend() });
    await store.set('svc', 'acc', 'right-value');
    expect(await store.get('svc', 'missing')).toBeUndefined();
    expect(await store.verify('svc', 'acc', 'wrong-value')).toBe(false);
    expect(await store.verify('svc', 'acc', 'right-value')).toBe(true);
    expect(await store.verify('svc', 'missing', 'right-value')).toBe(false);
  });

  it('rejects empty and oversized values', async () => {
    const store = new CredentialStore({ backend: new MemoryCredentialBackend() });
    await expect(store.set('svc', 'acc', '')).rejects.toBeInstanceOf(CredentialStoreError);
    await expect(store.set('svc', 'acc', 'x'.repeat(10_001))).rejects.toMatchObject({ code: 'TOO_LONG' });
  });

  it('delete removes the credential', async () => {
    const store = new CredentialStore({ backend: new MemoryCredentialBackend() });
    await store.set('svc', 'acc', 'value');
    await store.delete('svc', 'acc');
    expect(await store.get('svc', 'acc')).toBeUndefined();
  });

  it('preview never shows a full secret', () => {
    const short = CredentialStore.preview({} as never, 'shortone');
    expect(short).not.toContain('shortone');
    const long = CredentialStore.preview({} as never, 'a-very-long-secret-value-that-must-stay-hidden');
    expect(long).not.toContain('a-very-long-secret-value');
    expect(long).toContain('masked');
  });
});

describe('EncryptedFileCredentialBackend', () => {
  it('round-trips a secret through an encrypted file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byai-cred-'));
    try {
      const file = path.join(dir, 'credentials.enc.json');
      const backend = new EncryptedFileCredentialBackend({ file });
      await backend.set('svc', 'acc', 'file-secret');
      const second = new EncryptedFileCredentialBackend({ file });
      expect(await second.get('svc', 'acc')).toBe('file-secret');
      const raw = fs.readFileSync(file, 'utf8');
      expect(raw).not.toContain('file-secret');
      expect(raw).toContain('BYAI-CRED-V1');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails loudly with a sanitized error when the key changed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byai-cred-'));
    try {
      const file = path.join(dir, 'credentials.enc.json');
      const first = new EncryptedFileCredentialBackend({ file, keyHex: 'aa'.repeat(32) });
      await first.set('svc', 'acc', 'secret-one');
      const second = new EncryptedFileCredentialBackend({ file, keyHex: 'bb'.repeat(32) });
      await expect(second.get('svc', 'acc')).rejects.toMatchObject({ code: 'DECRYPT_FAILED' });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('WindowsDpapiCredentialBackend (win32 only)', () => {
  it('round-trips a secret through real DPAPI when available', async () => {
    if (process.platform !== 'win32') return;
    const backend = new WindowsDpapiCredentialBackend();
    const service = 'byai-test';
    const account = `dpapi-${Date.now()}`;
    try {
      await backend.set(service, account, 'dpapi-secret-value');
      expect(await backend.get(service, account)).toBe('dpapi-secret-value');
      expect(await backend.list()).toContainEqual({ service, account });
    } finally {
      await backend.delete(service, account);
      expect(await backend.get(service, account)).toBeUndefined();
    }
  }, 20_000);
});
