import { describe, expect, it } from 'vitest';
import { extensionOf, kindFromMagic, sanitizeName, sniffMismatch, validateByName } from '../src/validate';

describe('validateByName', () => {
  it('accepts allowed types with mapped kind and mime', () => {
    const r = validateByName('report.pdf', 100);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.kind).toBe('pdf');
      expect(r.mimeType).toBe('application/pdf');
    }
  });

  it('rejects executables and scripts', () => {
    for (const ext of ['exe', 'bat', 'cmd', 'ps1', 'vbs', 'jar', 'msi', 'scr']) {
      const r = validateByName(`evil.${ext}`, 100);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toContain('not accepted');
    }
  });

  it('rejects unknown extensions', () => {
    const r = validateByName('mystery.xyz', 100);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('allowed types');
  });

  it('rejects empty files', () => {
    const r = validateByName('empty.txt', 0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('empty');
  });

  it('rejects files over the limit with a human-readable reason', () => {
    const r = validateByName('big.txt', 100 * 1024 * 1024, 50 * 1024 * 1024);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('50 MiB');
  });

  it('maps code and image types', () => {
    const a = validateByName('script.ts', 10);
    expect(a.ok && a.kind).toBe('code');
    const b = validateByName('photo.png', 10);
    expect(b.ok && b.kind).toBe('image');
    const c = validateByName('book.docx', 10);
    expect(c.ok && c.kind).toBe('word');
  });
});

describe('sanitizeName', () => {
  it('keeps only the final path segment and blocks traversal', () => {
    expect(sanitizeName('..\\..\\evil.txt')).toBe('evil.txt');
    expect(sanitizeName('a/b/c.ts')).toBe('c.ts');
    expect(sanitizeName('../../../etc\\passwd')).toBe('passwd');
  });

  it('blocks dotfiles and Windows reserved names', () => {
    expect(sanitizeName('.hidden.txt')).toBe('hidden.txt');
    expect(sanitizeName('CON')).toBe('_CON');
    expect(sanitizeName('LPT1.xlsx')).toBe('_LPT1.xlsx');
  });

  it('collapses to a default when nothing remains', () => {
    expect(sanitizeName('   ... ...')).toBe('attachment');
  });
});

describe('magic sniffing', () => {
  const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

  it('matches a real PNG signature', () => {
    const b = new Uint8Array(16);
    [...'\x89PNG\r\n\x1a\n'].forEach((c, i) => (b[i] = c.charCodeAt(0)));
    expect(sniffMismatch('image', b)).toBeNull();
    expect(sniffMismatch('pdf', b)).toBe('the bytes do not look like a PDF');
  });

  it('matches zip magic for office files', () => {
    expect(sniffMismatch('word', bytes('PK\u0003\u0004rest'))).toBeNull();
  });

  it('kindFromMagic detects the real format', () => {
    const pdf = new Uint8Array(8);
    [...'%PDF-'].forEach((c, i) => (pdf[i] = c.charCodeAt(0)));
    expect(kindFromMagic(pdf)).toBe('pdf');
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    expect(kindFromMagic(png)).toBe('image');
    expect(kindFromMagic(bytes('PK\u0003\u0004'))).toBe('archive');
    expect(kindFromMagic(new Uint8Array(8))).toBeNull();
  });
});

describe('extensionOf', () => {
  it('handles casing and missing extensions', () => {
    expect(extensionOf('File.PDF')).toBe('pdf');
    expect(extensionOf('noext')).toBe('');
    expect(extensionOf('.hidden')).toBe('');
  });
});