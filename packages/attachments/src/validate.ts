import type { AttachmentKind } from './types';

const MB = 1024 * 1024;

export const DEFAULT_MAX_SIZE_BYTES = 50 * MB;

/**
 * Known extensions -> { mimeType, kind }. Anything outside this table is
 * rejected by default (allowed-types enforcement), except code/scripts are
 * accepted as inert text (they are never executed, see `isForbidden`).
 */
const TABLE: Record<string, { mime: string; kind: AttachmentKind }> = {
  pdf: { mime: 'application/pdf', kind: 'pdf' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kind: 'word' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', kind: 'excel' },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', kind: 'powerpoint' },
  csv: { mime: 'text/csv', kind: 'csv' },
  txt: { mime: 'text/plain', kind: 'text' },
  md: { mime: 'text/markdown', kind: 'markdown' },
  markdown: { mime: 'text/markdown', kind: 'markdown' },
  json: { mime: 'application/json', kind: 'json' },
  log: { mime: 'text/plain', kind: 'text' },
  yaml: { mime: 'text/yaml', kind: 'code' },
  yml: { mime: 'text/yaml', kind: 'code' },
  toml: { mime: 'text/toml', kind: 'code' },
  xml: { mime: 'application/xml', kind: 'code' },
  html: { mime: 'text/html', kind: 'code' },
  css: { mime: 'text/css', kind: 'code' },
  js: { mime: 'text/javascript', kind: 'code' },
  jsx: { mime: 'text/jsx', kind: 'code' },
  mjs: { mime: 'text/javascript', kind: 'code' },
  cjs: { mime: 'text/javascript', kind: 'code' },
  ts: { mime: 'text/typescript', kind: 'code' },
  tsx: { mime: 'text/tsx', kind: 'code' },
  py: { mime: 'text/x-python', kind: 'code' },
  rb: { mime: 'text/x-ruby', kind: 'code' },
  rs: { mime: 'text/x-rust', kind: 'code' },
  go: { mime: 'text/x-go', kind: 'code' },
  java: { mime: 'text/x-java', kind: 'code' },
  kt: { mime: 'text/x-kotlin', kind: 'code' },
  cs: { mime: 'text/x-csharp', kind: 'code' },
  c: { mime: 'text/x-c', kind: 'code' },
  h: { mime: 'text/x-c', kind: 'code' },
  cpp: { mime: 'text/x-c++src', kind: 'code' },
  hpp: { mime: 'text/x-c++hdr', kind: 'code' },
  php: { mime: 'text/x-php', kind: 'code' },
  sh: { mime: 'text/x-sh', kind: 'code' },
  sql: { mime: 'text/x-sql', kind: 'code' },
  png: { mime: 'image/png', kind: 'image' },
  jpg: { mime: 'image/jpeg', kind: 'image' },
  jpeg: { mime: 'image/jpeg', kind: 'image' },
  gif: { mime: 'image/gif', kind: 'image' },
  webp: { mime: 'image/webp', kind: 'image' },
  bmp: { mime: 'image/bmp', kind: 'image' },
  svg: { mime: 'image/svg+xml', kind: 'image' },
  mp3: { mime: 'audio/mpeg', kind: 'audio' },
  wav: { mime: 'audio/wav', kind: 'audio' },
  ogg: { mime: 'audio/ogg', kind: 'audio' },
  m4a: { mime: 'audio/mp4', kind: 'audio' },
  mp4: { mime: 'video/mp4', kind: 'video' },
  webm: { mime: 'video/webm', kind: 'video' },
  mov: { mime: 'video/quicktime', kind: 'video' },
  zip: { mime: 'application/zip', kind: 'archive' },
  tar: { mime: 'application/x-tar', kind: 'archive' },
  gz: { mime: 'application/gzip', kind: 'archive' },
};

/**
 * Windows-executable / auto-run categories that are rejected outright. This is
 * defense-in-depth: BY AI never executes attachments, but it must not even store
 * the most dangerous forms.
 */
const FORBIDDEN_EXTENSIONS = new Set([
  'exe', 'dll', 'com', 'bat', 'cmd', 'msi', 'msp', 'ms1', 'scr', 'ps1', 'psm1',
  'vbs', 'vbe', 'wsf', 'wsh', 'jar', 'hta', 'cpl', 'reg',
]);

export interface Validated {
  ok: true;
  extension: string;
  mimeType: string;
  kind: AttachmentKind;
}
export interface Rejected {
  ok: false;
  reason: string;
}

export type ValidationResult = Validated | Rejected;

/** Lowercase extension without the dot ('' when the name has none). */
export function extensionOf(name: string): string {
  const i = name.lastIndexOf('.');
  if (i <= 0 || i === name.length - 1) return '';
  return name.slice(i + 1).toLowerCase();
}

/**
 * Clean a user-supplied file name so a surface can safely display it: only the
 * final path segment survives, control characters are stripped, dotfiles and
 * Windows reserved names are neutralized.
 */
export function sanitizeName(raw: string): string {
  let name = (raw.split(/[\\/]/).pop() ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  name = name.replace(/^\.*/, '').trim();
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) {
    name = `_${name}`;
  }
  if (!name || /^\.+$/.test(name)) name = 'attachment';
  if (name.length > 140) name = `${name.slice(0, 136)}…${extensionOf(name) ? `.${extensionOf(name)}` : ''}`;
  return name;
}

/** Validate by name + verified byte size. The buffer sniffing is done on top. */
export function validateByName(name: string, sizeBytes: number, maxSizeBytes = DEFAULT_MAX_SIZE_BYTES): ValidationResult {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) return { ok: false, reason: 'invalid file size' };
  if (sizeBytes === 0) return { ok: false, reason: 'the file is empty' };
  if (sizeBytes > maxSizeBytes) {
    const mb = Math.round((sizeBytes / MB) * 10) / 10;
    const lim = Math.round((maxSizeBytes / MB) * 10) / 10;
    return { ok: false, reason: `the file is ${mb} MiB; the limit is ${lim} MiB` };
  }
  const extension = extensionOf(name);
  if (!extension) return { ok: false, reason: 'the file has no recognizable extension' };
  if (FORBIDDEN_EXTENSIONS.has(extension)) return { ok: false, reason: `${extension} files are not accepted` };
  const entry = TABLE[extension];
  if (!entry) return { ok: false, reason: `.${extension} files are not on the allowed types list` };
  return { ok: true, extension, mimeType: entry.mime, kind: entry.kind };
}

/**
 * Lightweight magic-byte checks for formats whose header is cheap and reliable.
 * Returns `null` when the format has no cheap signature (used defensively).
 */
export function sniffMismatch(kind: AttachmentKind, firstBytes: Uint8Array): string | null {
  const has = (sig: string, offset = 0): boolean =>
    [...sig].every((c, i) => firstBytes[offset + i] === c.charCodeAt(0));

  if (kind === 'image') {
    if (has('\x89PNG\r\n\x1a\n')) return null;
    if (has('\xff\xd8\xff')) return null;
    if (has('GIF87a') || has('GIF89a')) return null;
    if (has('RIFF') && has('WEBP', 8)) return null;
    if (has('BM')) return null;
    if (has('<?xml') || has('<svg')) return null;
    return 'the bytes do not look like the declared image format';
  }
  if (kind === 'pdf') {
    return has('%PDF-') ? null : 'the bytes do not look like a PDF';
  }
  if (kind === 'word' || kind === 'excel' || kind === 'powerpoint' || kind === 'archive') {
    return has('PK\u0003\u0004') || has('PK\u0005\u0006') ? null : 'the bytes do not look like a Zip archive';
  }
  return null;
}

/** Guess `kind` from the real bytes when the extension table is inconclusive. */
export function kindFromMagic(firstBytes: Uint8Array): AttachmentKind | null {
  if (firstBytes.length >= 4 && firstBytes[0] === 0x50 && firstBytes[1] === 0x4b) return 'archive';
  if (firstBytes.length < 8) return null;
  if ([...'\x89PNG\r\n\x1a\n'].every((c, i) => firstBytes[i] === c.charCodeAt(0))) return 'image';
  if (firstBytes[0] === 0xff && firstBytes[1] === 0xd8 && firstBytes[2] === 0xff) return 'image';
  if (firstBytes[0] === 0x25 && firstBytes[1] === 0x50 && firstBytes[2] === 0x44 && firstBytes[3] === 0x46) return 'pdf';
  return null;
}

export function isCode(kind: AttachmentKind): boolean {
  return kind === 'code' || kind === 'json' || kind === 'csv' || kind === 'markdown' || kind === 'text';
}

export function isTextLike(kind: AttachmentKind): boolean {
  return isCode(kind);
}