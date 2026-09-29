import { describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ChainedAuditLog } from './audit-chain';

describe('ChainedAuditLog', () => {
  it('records entries with sequential numbers and verifiable chain', () => {
    const log = new ChainedAuditLog();
    log.record({ type: 'PAIRING_REQUEST', actor: 'relay', target: 'claim-1', detail: { name: 'Phone' } });
    log.record({ type: 'PAIRING_APPROVED', actor: 'desktop', target: 'claim-1' });
    log.record({ type: 'DEVICE_REVOKED', actor: 'desktop', target: 'phone-1', detail: { reason: 'user request' } });
    const v = log.verify();
    expect(v.ok).toBe(true);
    expect(v.checked).toBe(3);
    const list = log.list();
    expect(list[0].type).toBe('DEVICE_REVOKED'); // newest first
    expect(list[0].seq).toBe(3);
  });

  it('redacts secret-looking detail values before storage', () => {
    const log = new ChainedAuditLog();
    log.record({ type: 'CREDENTIAL_CONFIG_CHANGED', actor: 'desktop', detail: { apiKey: 'sk-abcdef1234567890abcdef', note: 'rotate' } });
    const stored = JSON.stringify(log.list()[0]);
    expect(stored).toContain('[REDACTED]');
    expect(stored).not.toContain('sk-abcdef');
  });

  it('detects edited entries (tampering)', () => {
    const log = new ChainedAuditLog();
    log.record({ type: 'PAIRING_APPROVED', actor: 'desktop' });
    log.record({ type: 'PAIRING_REJECTED', actor: 'desktop' });
    log.record({ type: 'DEVICE_REVOKED', actor: 'desktop' });
    // Edit the middle entry in place, as a tamperer would.
    const entry = log.list(3)[1];
    entry.actor = 'attacker';
    (log as unknown as { entries: typeof entry[] }).entries[1] = entry;
    const v = log.verify();
    expect(v.ok).toBe(false);
    expect(v.brokenAtSeq).toBe(2);
  });

  it('detects deleted entries', () => {
    const log = new ChainedAuditLog();
    log.record({ type: 'PAIRING_REQUEST', actor: 'relay' });
    log.record({ type: 'APPROVAL_REQUESTED', actor: 'desktop' });
    log.record({ type: 'APPROVAL_GRANTED', actor: 'desktop' });
    // Delete the second entry (splice the internal array).
    (log as unknown as { entries: unknown[] }).entries.splice(1, 1);
    const v = log.verify();
    expect(v.ok).toBe(false);
  });

  it('survives persistence: a reloaded log still verifies', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byai-chain-'));
    try {
      const file = path.join(dir, 'chain.json');
      const persistence = {
        load: () => (fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as never[]) : []),
        save: (entries: never[]) => fs.writeFileSync(file, JSON.stringify(entries)),
      };
      const first = new ChainedAuditLog({ persistence });
      first.record({ type: 'KNOWLEDGE_IMPORT', actor: 'desktop', detail: { source: 'Physics Notes.pdf' } });
      first.record({ type: 'TRANSFER_COMPLETED', actor: 'desktop', detail: { transferId: 'tr_1' } });
      const second = new ChainedAuditLog({ persistence });
      expect(second.verify().ok).toBe(true);
      expect(second.list().length).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('file contents never land in the audit trail', () => {
    const log = new ChainedAuditLog();
    log.record({ type: 'TRANSFER_REQUESTED', actor: 'desktop', detail: { filename: 'doc.pdf', size: 1234 } });
    const stored = JSON.stringify(log.list()[0]);
    expect(stored).not.toMatch(/PK\u0003\u0004/);
    expect(stored).toContain('doc.pdf'); // metadata is fine
  });
});
