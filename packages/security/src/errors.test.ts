import { describe, expect, it } from 'vitest';
import { FriendlyError } from './errors';

describe('FriendlyError', () => {
  it('maps known codes to friendly sentences with no stack traces', () => {
    const out = FriendlyError.from({ code: 'RELAY_UNREACHABLE' }, { subsystem: 'companion-relay' });
    expect(out.message).toBe("BY AI couldn't connect to your phone right now.");
    expect(JSON.stringify(out)).not.toMatch(/stack/i);
    expect(out.hasDetails).toBe(true);
  });

  it('never includes the raw error text or stack in the friendly message or details', () => {
    const raw = new Error('secret-internal-detail password=hunter2 at C:\\Users\\x\\secret.ts:1:1');
    const out = FriendlyError.from(raw, { domain: 'AI' });
    expect(JSON.stringify(out)).not.toContain('secret-internal-detail');
    expect(JSON.stringify(out)).not.toContain('hunter2');
    expect(JSON.stringify(out)).not.toContain('C:\\Users');
  });

  it('falls back to the DEFAULT sentence for unknown errors', () => {
    const out = FriendlyError.from(new Error('anything'));
    expect(out.message).toBe('BY AI couldn\'t complete that request.');
    expect(out.details?.code).toBe('INTERNAL_ERROR');
  });

  it('filters technical context to the allowlist and redacts values', () => {
    const out = FriendlyError.from({ code: 'RELAY_UNREACHABLE' }, {
      subsystem: 'relay',
      technical: {
        host: '192.168.1.64',
        port: 8787,
        token: 'Bearer abcdef123456',
        password: 'hunter2',
        randomJunk: 'must-not-appear',
      },
    });
    const tech = out.details?.technical ?? {};
    expect(tech.host).toBe('192.168.1.64');
    expect(tech.port).toBe('8787');
    expect(tech.token).toBe('[REDACTED]');
    expect(tech.password).toBeUndefined();
    expect(tech.randomJunk).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain('must-not-appear');
  });

  it('produces unique diagnostic IDs with the expected prefix', () => {
    const a = FriendlyError.from({ code: 'AI_TIMEOUT' });
    const b = FriendlyError.from({ code: 'AI_TIMEOUT' });
    expect(a.details?.diagnosticId).toMatch(/^diag_/);
    expect(b.details?.diagnosticId).toMatch(/^diag_/);
    expect(a.details?.diagnosticId).not.toBe(b.details?.diagnosticId);
  });

  it('formatDetails lists only safe fields', () => {
    const out = FriendlyError.from({ code: 'DEVICE_OFFLINE' }, { subsystem: 'devices', technical: { deviceId: 'phone-1' } });
    const lines = FriendlyError.formatDetails(out.details!);
    expect(lines.join('\n')).toContain('Error code: DEVICE_OFFLINE');
    expect(lines.join('\n')).toContain('Diagnostic ID: diag_');
    expect(lines.join('\n')).toContain('deviceId: phone-1');
  });

  it('covers the required friendly examples from the spec', () => {
    expect(FriendlyError.from({ code: 'RELAY_UNREACHABLE' }).message).toContain("couldn't connect to your phone");
    expect(FriendlyError.from({ code: 'PAIRING_PENDING_CONFIRMATION' }).message).toContain('needs approval');
    expect(FriendlyError.from({ code: 'VOICE_UNAVAILABLE' }).message).toContain('Voice input is currently unavailable');
    expect(FriendlyError.from({ code: 'KNOWLEDGE_IMPORT_FAILED' }).message).toContain("knowledge source couldn't be processed");
  });
});
