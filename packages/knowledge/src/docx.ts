import zlib from 'zlib';

/**
 * Minimal DOCX text extractor. A .docx file is a ZIP archive containing
 * WordprocessingML XML. This module reads the central directory with raw
 * byte parsing (no external zip dependency), inflates the needed entries and
 * strips the markup to plain text. Complex documents (text boxes, tables
 * with concurrency, headers/footers) are handled best-effort.
 */

interface ZipEntry {
  name: string;
  method: number;
  offset: number;
  compressedSize: number;
}

const CD_SIGNATURE = 0x02014b50;
const EOCD_SIGNATURE = 0x06054b50;

export class DocxExtractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocxExtractError';
  }
}

export function extractDocxText(buf: Buffer): string {
  const entries = readCentralDirectory(buf);

  const textEntries = entries
    .filter((e) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(e.name))
    .sort((a, b) => rankEntry(a.name) - rankEntry(b.name));

  if (textEntries.length === 0) {
    throw new DocxExtractError('DOCX_INVALID: no document.xml found in the archive.');
  }

  const parts: string[] = [];
  for (const entry of textEntries) {
    const data = decompressEntry(buf, entry);
    const xml = data.toString('utf-8');
    const text = xmlToText(xml);
    if (text.trim()) parts.push(text);
  }
  return parts.join('\n\n');
}

function rankEntry(name: string): number {
  if (name === 'word/document.xml') return 0;
  if (name.startsWith('word/header')) return 1;
  if (name.startsWith('word/footer')) return 2;
  return 3;
}

function readCentralDirectory(buf: Buffer): ZipEntry[] {
  // Locate End Of Central Directory (scan last 64KB for signature).
  const scanStart = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= scanStart; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new DocxExtractError('DOCX_INVALID: no end-of-central-directory found (not a zip?).');

  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const cdCount = buf.readUInt16LE(eocdOffset + 10);

  const entries: ZipEntry[] = [];
  let pos = cdOffset;
  for (let n = 0; n < cdCount; n++) {
    if (buf.readUInt32LE(pos) !== CD_SIGNATURE) break;
    const method = buf.readUInt16LE(pos + 10);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.toString('utf-8', pos + 46, pos + 46 + nameLen);
    entries.push({ name, method, offset: localOffset, compressedSize });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function decompressEntry(buf: Buffer, entry: ZipEntry): Buffer {
  // Local file header
  const fnLen = buf.readUInt16LE(entry.offset + 26);
  const extraLen = buf.readUInt16LE(entry.offset + 28);
  const dataStart = entry.offset + 30 + fnLen + extraLen;
  const raw = buf.subarray(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) {
    try {
      return zlib.inflateRawSync(raw);
    } catch (e) {
      throw new DocxExtractError('DOCX_DEFLATE_FAILED');
    }
  }
  throw new DocxExtractError(`DOCX_UNSUPPORTED_COMPRESSION: method ${entry.method}`);
}

function xmlToText(xml: string): string {
  let s = xml;
  // WordprocessingML: paragraphs, tabs, line breaks.
  s = s.replace(/<w:p[ >]/g, '\n<w:p ');
  s = s.replace(/<\/w:p>/g, '\n');
  s = s.replace(/<w:tab[^>]*\/>/g, '\t');
  s = s.replace(/<w:br[^>]*\/>/g, '\n');
  s = s.replace(/<w:cr[^>]*\/>/g, '\n');
  // Strip anything inside <w:comment...>...</w:comment> (comments are not content)
  s = s.replace(/<w:comments[\s\S]*?<\/w:comments>/g, '');
  // Hyperlink text stays, only remove the surrounding elements.
  s = s.replace(/<[^>]+>/g, '');
  s = s.replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
  // Normalise whitespace per line, drop over-empty lines.
  const lines = s
    .split('\n')
    .map((l) => l.replace(/[ \t\r]+/g, ' ').trim())
    .filter(Boolean);
  return lines.join('\n');
}