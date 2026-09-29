import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { inflateSync, inflateRawSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import type { AttachmentKind, AttachmentPreview } from './types';

export interface ExtractInput {
  /** Absolute path of the stored file to inspect. */
  sourcePath: string;
  /** Bytes as read from disk, when the caller already has them. */
  sizeBytes: number;
  name: string;
  kind: AttachmentKind;
  mimeType: string;
  sha256: string;
  createdAt: string;
  id: string;
  signal?: AbortSignal;
}

export interface ExtractOptions {
  charLimit?: number;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const e = new Error('cancelled');
    (e as Error & { cancelled?: boolean }).cancelled = true;
    throw e;
  }
}

/** Decode bytes to a clean UTF-8 string, stripping a BOM if present. */
export function decodeUtf8(buf: Uint8Array | Buffer): string {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return Buffer.from(buf.slice(3)).toString('utf8');
  }
  return Buffer.from(buf).toString('utf8');
}

const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'log', 'json', 'yaml', 'yml', 'toml', 'xml', 'html', 'css', 'csv']);
const CODE_EXT = new Set([
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'py', 'rb', 'rs', 'go', 'java', 'kt', 'cs', 'c', 'h', 'cpp', 'hpp', 'php', 'sh', 'sql',
]);

export function extKind(extension: string): 'textlike' | 'code' | null {
  if (TEXT_EXT.has(extension)) return 'textlike';
  if (CODE_EXT.has(extension)) return 'code';
  return null;
}

/**
 * A short, real summary of a document: for code/markup the first chars; for
 * CSV the first rows (plus a column count of row 1).
 */
function textLikePreview(extension: string, text: string, limit: number): { text: string; truncated: boolean } {
  const base = text.replace(/\r\n/g, '\n');
  if (extension === 'csv') {
    const lines = base.trimEnd().split('\n');
    const first = lines[0]?.split(',').length ?? 0;
    let out = lines.slice(0, 40).join('\n');
    if (lines.length > 40) out += `\n… +${lines.length - 40} more rows`;
    return {
      text: `CSV · ${lines.length} rows\n${out}`.slice(0, limit),
      truncated: base.length > limit,
    };
  }
  if (extension === 'json' && base.length <= 1024 * 1024) {
    try {
      const parsed = JSON.parse(base);
      const summarized = Array.isArray(parsed)
        ? { array: true, length: parsed.length, keys: parsed[0] && typeof parsed[0] === 'object' ? Object.keys(parsed[0] as object) : undefined }
        : { object: true, keys: Object.keys(parsed), entries: Object.entries(parsed).length };
      const pretty = JSON.stringify(summarized, null, 2);
      return { text: `JSON snapshot\n${pretty}`.slice(0, limit), truncated: true };
    } catch {
      /* not valid JSON; fall through to raw text */
    }
  }
  return { text: base.slice(0, limit), truncated: base.length > limit };
}

/** Parse image dimensions from real headers (PNG/JPEG/GIF/WebP/BMP). */
export function imageDimensions(input: Uint8Array): { width: number; height: number } | null {
  const buf = Buffer.from(input);
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let off = 2;
    while (off + 9 < buf.length) {
      if (buf[off] !== 0xff) {
        off += 1;
        continue;
      }
      const marker = buf[off + 1];
      const len = (buf[off + 2] << 8) | buf[off + 3];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const h = ((buf[off + 5] << 8) | buf[off + 6]) & 0xffff;
        const w = ((buf[off + 7] << 8) | buf[off + 8]) & 0xffff;
        if (h > 0 && w > 0) return { width: w, height: h };
      }
      off += 2 + len;
    }
    return null;
  }
  if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    return { width: buf[6] | (buf[7] << 8), height: buf[8] | (buf[9] << 8) };
  }
  if (buf.length >= 12 && buf[0] === 0x42 && buf[1] === 0x4d && buf.length >= 26) {
    const w = buf.readInt32LE(18);
    const h = buf.readInt32LE(22);
    if (w > 0 && h > 0) return { width: w, height: h };
    return null;
  }
  if (buf.length >= 20 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) {
    const fourcc = decodeUtf8(buf.subarray(12, 16));
    if (fourcc === 'VP8 ') {
      // key frame: 16-18 frame tag, 19-21 start code 0x9d 0x01 0x2a, 22-23 width-1, 24-25 height-1 (14-bit, LE)
      if (buf.length < 26 || buf[19] !== 0x9d || buf[20] !== 0x01 || buf[21] !== 0x2a) return null;
      const w = buf[22] + ((buf[23] & 0x3f) << 8);
      const h = buf[24] + ((buf[25] & 0x3f) << 8);
      if (w > 0 && h > 0) return { width: w, height: h };
      return null;
    }
    if (fourcc === 'VP8L') {
      // lossless: byte 16 signature 0x2f, then 4 bytes of packed width-1/height-1
      if (buf.length < 21 || buf[16] !== 0x2f) return null;
      const bits = buf[17] | (buf[18] << 8) | (buf[19] << 16) | (buf[20] << 24);
      const w = 1 + (bits & 0x3fff);
      const h = 1 + ((bits >>> 14) & 0x3fff);
      return { width: w, height: h };
    }
    if (fourcc === 'VP8X') {
      // extended: byte 16 flags, 17-19 reserved, 20-22 width-1, 23-25 height-1 (LE, 24-bit)
      if (buf.length < 26) return null;
      const w = 1 + (buf[20] | (buf[21] << 8) | (buf[22] << 16));
      const h = 1 + (buf[23] | (buf[24] << 8) | (buf[25] << 16));
      return { width: w, height: h };
    }
    return null;
  }
  return null;
}

/**
 * Real, dependency-free PDF text extraction: inflates FlateDecode content
 * streams and collects the text-showing operators. Bounds the scan, so malformed
 * PDFs cannot hang the caller.
 */
export function pdfTextPreview(input: Uint8Array, limit: number, maxBytesToScan: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(input);
  if (buf.length > maxBytesToScan) return { text: '', truncated: true };
  const collected: string[] = [];
  let count = 0;
  let i = 0;
  let streams = 0;
  while (i < buf.length - 6) {
    const s = buf.indexOf(Buffer.from('stream'), i);
    if (s < 0) break;
    const e = buf.indexOf(Buffer.from('endstream'), s + 7);
    if (e < 0) {
      i = s + 6; // malformed: skip past this "stream" so progress is guaranteed
      continue;
    }
    i = e + 9; // always advance before doing any work
    streams += 1;
    if (streams > 10_000) break;
    const dict = decodeUtf8(buf.subarray(Math.max(0, s - 2048), s));
    if (!/\/FlateDecode/.test(dict)) continue;
    const dataBuf = buf.subarray(s + 6, Math.max(s + 7, e));
    // PDF spec: stream\n then data.
    const dataStart = dataBuf[0] === 0x0a ? 1 : dataBuf[0] === 0x0d && dataBuf[1] === 0x0a ? 2 : 0;
    const raw = dataBuf.subarray(dataStart);
    let decoded: Buffer | null = null;
    try {
      decoded = inflateSync(raw);
    } catch {
      try {
        decoded = inflateRawSync(raw);
      } catch {
        /* not stored/deflate — skip */
      }
    }
    if (!decoded) continue;
    const text = decoded.toString('latin1');
    const re = /\(((?:\\.|[^\\()])*)\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null && count < limit) {
      const unescaped = m[1]
        .replace(/\\([nrtbf()\\])/g, (_all, c: string) => ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' }[c] ?? ''))
        .replace(/\\\d{1,3}/g, (_all) => '');
      if (unescaped.trim()) {
        collected.push(unescaped);
        count += unescaped.length;
      }
    }
  }
  const text = collected.join(' ').replace(/\s+/g, ' ').trim();
  return { text: text.slice(0, limit), truncated: text.length > limit };
}

/** Strip XML and decode common entities, keeping paragraph boundaries. */
export function xmlToText(xml: string): string {
  let out = xml
    .replace(/<\/w:p>/g, '\n')
    .replace(/<\/a:p>|<\/a:t>/g, '\n')
    .replace(/<\/w:tc>|<\/wtc>|<\/td>/g, ' · ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(parseInt(dec, 10)));
  out = out.replace(/[ \t]{2,}/g, ' ').replace(/ *\n */g, '\n');
  return out.trim().slice(0, 64000);
}

/** Read a batch of XML parts from an extracted Office folder. */
async function officeXmlToText(dir: string, parts: string[], signal: AbortSignal | undefined): Promise<{ text: string; truncated: boolean }> {
  const limit = 64_000;
  let out = '';
  for (const part of parts) {
    throwIfAborted(signal);
    try {
      const xml = await readFile(join(dir, part), 'utf8');
      out += xmlToText(xml) + '\n';
      if (out.length > limit) break;
    } catch {
      /* missing part — fine in minimal archives */
    }
  }
  return { text: out.trim().slice(0, limit), truncated: out.length > limit };
}

const OFFICE_PARTS: Record<'docx' | 'xlsx' | 'pptx', string[]> = {
  docx: ['word/document.xml'],
  xlsx: ['xl/sharedStrings.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/worksheets/sheet3.xml'],
  pptx: ['ppt/slides/slide1.xml', 'ppt/slides/slide2.xml', 'ppt/slides/slide3.xml'],
};

function extractZipTo(sourcePath: string, destDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn('tar', ['-xf', sourcePath, '-C', destDir], {
      windowsHide: true,
      stdio: 'ignore',
    });
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error('extraction timed out'));
    }, 15_000);
    proc.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`extraction failed with code ${code}`));
    });
  });
}

const ZIPA_CAP = 30 * 1024 * 1024;

/** Extract text from DOCX/XLSX/PPTX by unpacking the Zip and reading the XML parts. */
export async function officeTextPreview(
  sourcePath: string,
  ext: 'docx' | 'xlsx' | 'pptx',
  sizeBytes: number,
  signal: AbortSignal | undefined
): Promise<{ text: string; truncated?: boolean; reason?: string }> {
  if (sizeBytes > ZIPA_CAP) return { text: '', reason: `archive is ${Math.round(sizeBytes / 1024 / 1024)} MiB; text preview is limited to ${ZIPA_CAP / 1024 / 1024} MiB` };
  const dir = await mkdtemp(join(tmpdir(), 'byai-attach-'));
  try {
    throwIfAborted(signal);
    await extractZipTo(sourcePath, dir);
    throwIfAborted(signal);
    return await officeXmlToText(dir, OFFICE_PARTS[ext], signal);
  } catch (err) {
    if (err instanceof Error && 'cancelled' in err) throw err;
    return { text: '', reason: err instanceof Error ? err.message : 'could not unpack the Office file' };
  } finally {
    void rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Produce a preview with real extracted facts; never guesses content. */
export async function extractPreview(input: ExtractInput, options: ExtractOptions = {}): Promise<AttachmentPreview> {
  const limit = options.charLimit ?? 64_000;
  const base: AttachmentPreview = {
    id: input.id,
    originalName: input.name,
    kind: input.kind,
    mimeType: input.mimeType,
    sizeBytes: input.sizeBytes,
    sha256: input.sha256,
    createdAt: input.createdAt,
  };

  const ext = extname(input.name).slice(1).toLowerCase();
  const textLike = extKind(ext);

  if (textLike) {
    throwIfAborted(input.signal);
    let raw = '';
    try {
      const fd = await readFile(input.sourcePath);
      raw = decodeUtf8(fd);
      throwIfAborted(input.signal);
    } catch (err) {
      if (err instanceof Error && 'cancelled' in err) throw err;
      return { ...base, reason: err instanceof Error ? err.message : 'could not read the file' };
    }
    const p = textLikePreview(ext, raw, limit);
    return { ...base, text: p.text, truncated: p.truncated };
  }

  if (input.kind === 'image') {
    throwIfAborted(input.signal);
    try {
      const head = await readFile(input.sourcePath);
      const dims = imageDimensions(new Uint8Array(head));
      return { ...base, width: dims?.width, height: dims?.height };
    } catch (err) {
      return { ...base, reason: err instanceof Error ? err.message : 'could not read the image header' };
    }
  }

  if (input.kind === 'pdf') {
    throwIfAborted(input.signal);
    try {
      const buf = await readFile(input.sourcePath);
      const p = pdfTextPreview(new Uint8Array(buf), limit, ZIPA_CAP);
      return p.truncated && !p.text
        ? { ...base, reason: `PDF is ${Math.round(input.sizeBytes / 1024 / 1024 * 10) / 10} MiB; text preview is limited` }
        : p.text
          ? { ...base, text: p.text.trim(), truncated: p.truncated }
          : { ...base, reason: 'no text content was found in this PDF' };
    } catch (err) {
      return { ...base, reason: err instanceof Error ? err.message : 'could not read the PDF' };
    }
  }

  if (input.kind === 'word' || input.kind === 'excel' || input.kind === 'powerpoint') {
    const p = await officeTextPreview(input.sourcePath, ext as 'docx' | 'xlsx' | 'pptx', input.sizeBytes, input.signal);
    if (p.reason) return { ...base, reason: p.reason };
    return p.text ? { ...base, text: p.text, truncated: p.truncated ?? false } : { ...base, reason: 'no text content was found in this Office file' };
  }

  // audio / video / archive / other: real metadata only, honorably skipped.
  return { ...base, reason: input.kind === 'archive' ? 'text preview is not produced for archives' : 'no text preview for this media type' };
}