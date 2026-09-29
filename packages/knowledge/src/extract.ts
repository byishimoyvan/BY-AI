import fs from 'fs/promises';
import path from 'path';
import zlib from 'zlib';
import { extractDocxText, DocxExtractError } from './docx';

export interface ExtractResult {
  text: string;
  type: string;
  /** For PDFs: text of each page (1-based index = page number). Present only when pages are known. */
  pages?: string[];
}

export class ExtractError extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message);
    this.name = 'ExtractError';
  }
}

const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.html',
  '.htm',
  '.css',
  '.csv',
  '.tsv',
  '.yaml',
  '.yml',
  '.xml',
  '.log',
  '.ini',
  '.toml',
  '.env.keys',
]);

const CODE_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.py', '.rs', '.go', '.java', '.cpp', '.c', '.h', '.hpp',
  '.cs', '.rb', '.php', '.swift', '.kt', '.sh', '.ps1', '.bash',
  '.sql', '.sol', '.prisma', '.graphql', '.vue',
]);

/**
 * Extract readable text from a local document. Text-based formats are read
 * directly. PDFs get a best-effort extraction (FlateDecode streams, Tj/TJ
 * text operators). DOCX files are unpacked from their ZIP container with a
 * minimal parser. Unsupported formats raise ExtractError so the caller can
 * report honestly.
 */
export async function extractText(filePath: string): Promise<ExtractResult> {
  const ext = path.extname(filePath).toLowerCase();
  const name = path.basename(filePath);

  if (TEXT_EXTENSIONS.has(ext)) {
    const text = await fs.readFile(filePath, 'utf-8');
    return { text, type: CODE_EXTENSIONS.has(ext) ? 'code' : 'text' };
  }

  if (ext === '.pdf') {
    const { text, pages } = extractPdfTextWithPages(await fs.readFile(filePath));
    if (!text.trim()) {
      throw new ExtractError('PDF_EMPTY', `Could not extract text from ${name} (unsupported PDF encoding).`);
    }
    return { text, type: 'pdf', pages };
  }

  if (ext === '.docx') {
    const buf = await fs.readFile(filePath);
    return extractDocx(buf, name);
  }

  throw new ExtractError(
    'UNSUPPORTED_TYPE',
    `File type '${ext || 'unknown'}' is not supported for import. Supported: text-based files, PDF and DOCX.`
  );
}

/**
 * Extract text from an already-loaded buffer (used for URL downloads where
 * there is no on-disk file). Mirrors extractText's binary handling.
 */
export function extractTextFromBuffer(buf: Buffer, name: string, mime?: string | null): ExtractResult {
  const ext = path.extname(name).toLowerCase();
  if (ext === '.docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return extractDocx(buf, name);
  }
  if (ext === '.pdf' || mime === 'application/pdf') {
    const { text, pages } = extractPdfTextWithPages(buf);
    if (!text.trim()) {
      throw new ExtractError('PDF_EMPTY', `Could not extract text from ${name} (unsupported PDF encoding).`);
    }
    return { text, type: 'pdf', pages };
  }
  if (TEXT_EXTENSIONS.has(ext)) {
    const text = buf.toString('utf-8');
    return { text, type: CODE_EXTENSIONS.has(ext) ? 'code' : 'text' };
  }
  throw new ExtractError('UNSUPPORTED_TYPE', `Downloaded content (${name}) is not a supported document type.`);
}

function extractDocx(buf: Buffer, name: string): ExtractResult {
  try {
    const text = extractDocxText(buf);
    if (!text.trim()) {
      throw new ExtractError('DOCX_EMPTY', `Could not extract text from ${name}.`);
    }
    return { text, type: 'docx' };
  } catch (e) {
    if (e instanceof ExtractError) throw e;
    if (e instanceof DocxExtractError) throw new ExtractError('DOCX_INVALID', `${e.message} (${name})`);
    throw new ExtractError('DOCX_INVALID', `Could not parse ${name} as a DOCX archive.`);
  }
}

/**
 * Minimal PDF text extraction: reads raw bytes, decompresses FlateDecode
 * streams, and pulls text from Tj / TJ / ' / " operators. Not a full PDF
 * renderer - complex layouts may produce partial text.
 */
async function extractPdfText(filePath: string): Promise<string> {
  const buf = await fs.readFile(filePath);
  return extractPdfTextWithPages(buf).text;
}

/**
 * Page-aware PDF extraction.
 *
 * The raw stream order in a PDF does NOT equal page order, so page numbers
 * are reconstructed from the page tree: each `/Type /Page` object maps to a
 * `/Contents N 0 R` reference, and only streams belonging to a page object
 * are counted, in object-number order within that page. When the mapping
 * cannot be established, pages is undefined and callers must NOT invent page
 * numbers — a fabricated "page 10" is worse than no citation.
 */
export function extractPdfTextWithPages(buf: Buffer): { text: string; pages?: string[] } {
  const latin = buf.toString('latin1');

  // 1. Collect every decompressed stream with its object number.
  const streams = new Map<number, string>(); // object number -> decoded text
  const streamPattern = /(\d+)\s+0\s+obj[\s\S]*?stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let sm: RegExpExecArray | null;
  while ((sm = streamPattern.exec(latin)) !== null) {
    const objNum = Number(sm[1]);
    let data: Buffer;
    try {
      data = zlib.inflateSync(Buffer.from(sm[2], 'latin1'));
    } catch {
      try {
        data = zlib.inflateRawSync(Buffer.from(sm[2], 'latin1'));
      } catch {
        continue;
      }
    }
    const part = extractPdfTextOperators(data.toString('latin1'));
    if (part && !streams.has(objNum)) streams.set(objNum, part);
  }

  // 2. Map page objects to their content streams via /Contents references.
  //    /Type /Page ... /Contents N 0 R (single stream) is the common case;
  //    /Contents [N 0 R ...] arrays are followed too.
  const pages: string[] = [];
  const pagePattern = /(\d+)\s+0\s+obj[^>]*?\/Type\s*\/Page[^\w>][\s\S]{0,600}?\/Contents\s+(?:\[([^\]]+)\]|(\d+)\s+0\s+R)/g;
  let pm: RegExpExecArray | null;
  while ((pm = pagePattern.exec(latin)) !== null) {
    const refs: number[] = [];
    if (pm[2] !== undefined) {
      for (const n of pm[2].matchAll(/(\d+)\s+0\s+R/g)) refs.push(Number(n[1]));
    } else if (pm[3]) {
      refs.push(Number(pm[3]));
    }
    const pageText = refs
      .map((r) => streams.get(r) ?? '')
      .filter((t) => t.trim())
      .join(' ')
      .trim();
    pages.push(pageText);
  }

  // 3. Fallback: any decoded stream that page mapping missed (order is
  //    stream order, NOT page order — only used when no page tree matched).
  if (pages.length === 0) {
    const all = [...streams.entries()].sort((a, b) => a[0] - b[0]).map(([, t]) => t);
    return { text: all.join('\n') };
  }

  return { text: pages.filter((p) => p.trim()).join('\n'), pages };
}

function extractPdfTextOperators(s: string): string {
  const out: string[] = [];
  // (text) Tj   |  [(...)(...)] TJ   | ' and " string-show operators
  const re = /\(((?:[^()\\]|\\.)*)\)\s*(?:Tj|'|")|\[((?:[^\[\]\\]|\\.)*)\]\s*TJ/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    let text = m[1] ?? m[2] ?? '';
    text = text
      .replace(/\\([()\\])/g, '$1')
      .replace(/\\n/g, ' ')
      .replace(/\\r/g, ' ');
    if (text.trim()) out.push(text);
  }
  return out.join(' ');
}