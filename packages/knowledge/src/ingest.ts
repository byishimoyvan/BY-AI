import crypto from 'crypto';
import path from 'path';
import { chunkText } from './chunker';
import { KnowledgeChunkRecord } from './types';

export function sha256Hex(data: string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Rough line mapping for a chunk. Given the full text and the chunk boundary
 * substrings we can approximate first/last line numbers without a full line
 * index walk.
 */
export function lineRange(text: string, chunk: string): { lineStart: number | null; lineEnd: number | null } {
  if (!chunk) return { lineStart: null, lineEnd: null };
  const start = text.indexOf(chunk);
  if (start < 0) return { lineStart: null, lineEnd: null };
  const before = text.slice(0, start);
  const chunkLen = chunk.length;
  const within = text.slice(start, Math.min(start + chunkLen, text.length));
  const lineStart = Math.max(1, (before.match(/\n/g)?.length ?? 0) + 1);
  const lineEnd = lineStart + ((within.match(/\n/g)?.length ?? 0));
  return { lineStart, lineEnd };
}

export function detectHeader(chunk: string, type: string): string | null {
  if (type !== 'text' && type !== 'markdown') return null;
  const m = chunk.match(/^(#{1,6})\s+(.+)$/m);
  return m ? m[2].trim().slice(0, 120) : null;
}

const EXT_LANGUAGE: Record<string, string> = {
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
  '.ts': 'typescript', '.tsx': 'typescript',
  '.py': 'python', '.rs': 'rust', '.go': 'go', '.java': 'java',
  '.cpp': 'cpp', '.c': 'c', '.h': 'c', '.hpp': 'cpp',
  '.cs': 'csharp', '.rb': 'ruby', '.php': 'php', '.swift': 'swift',
  '.kt': 'kotlin', '.sh': 'shell', '.ps1': 'powershell', '.bash': 'shell',
  '.sql': 'sql', '.sol': 'solidity', '.prisma': 'prisma', '.graphql': 'graphql',
  '.vue': 'vue', '.json': 'json', '.yml': 'yaml', '.yaml': 'yaml', '.css': 'css',
};

export function languageFor(name: string): string | null {
  return EXT_LANGUAGE[path.extname(name).toLowerCase()] ?? null;
}

/**
 * Lightweight, honest code-symbol scanner. Regex-based, not a real parser:
 * it surfaces function/method/class declarations so a project index can help
 * locate code fast. Complex syntax may be missed.
 */
export function scanCodeSymbols(code: string): { functions: string[]; classes: string[]; imports: string[] } {
  const functions: string[] = [];
  const classes: string[] = [];
  const imports: string[] = [];

  const fnRe = /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(|=>)|(?:public|private|protected)?\s*(?:async\s*)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::[^={]+)?\{/g;
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(code)) !== null) {
    const name = m[1] ?? m[2] ?? m[3];
    if (name && !functions.includes(name) && !/^(if|for|while|switch|catch)$/.test(name)) {
      functions.push(name);
    }
  }

  const classRe = /(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/g;
  while ((m = classRe.exec(code)) !== null) {
    if (m[1] && !classes.includes(m[1])) classes.push(m[1]);
  }

  const importRe = /^\s*import\s+(?:(?:type\s+)?\{[^}]*\}|[\w*]+|\s*)\s*from\s*['"]([^'"]+)['"]|^\s*import\s+[\s\S]*?\s*from\s*['"]([^'"]+)['"]|^\s*require\(['"]([^'"]+)['"]\)/gm;
  while ((m = importRe.exec(code)) !== null) {
    const mod = m[1] ?? m[2] ?? m[3];
    if (mod && !imports.includes(mod)) imports.push(mod);
  }

  return {
    functions: functions.slice(0, 100),
    classes: classes.slice(0, 50),
    imports: imports.slice(0, 100),
  };
}

const MAX_SCAN_CHARS = 200_000;

export function scanCodeSymbolsSafely(code: string) {
  return scanCodeSymbols(code.slice(0, MAX_SCAN_CHARS));
}

export interface PreparedSource {
  name: string;
  type: string;
  path: string | null;
  url: string | null;
  content: string;
  hash: string;
  metadata: Record<string, unknown>;
  chunks: KnowledgeChunkRecord[];
  vectorReady: boolean;
}

export interface PrepareSourceOptions {
  content: string;
  type: string;
  name: string;
  path?: string | null;
  url?: string | null;
  metadata?: Record<string, unknown>;
  embed?: (text: string) => Promise<number[]>;
  /** Page texts (PDF): enables real page numbers on chunks. Undefined = pages unknown. */
  pages?: string[];
}

/**
 * Turn extracted text into indexable chunks. Optionally embeds each chunk;
 * a provider that returns [] means embeddings are unavailable, and the
 * source is reported as keyword-only (honest).
 *
 * When `pages` is provided (PDFs), each chunk inherits the real page number
 * of the page its text came from. Chunks spanning a page boundary record the
 * first page. When pages are unknown, chunks carry NO page number — callers
 * must not fabricate one.
 */
export async function prepareSource(opts: PrepareSourceOptions): Promise<PreparedSource> {
  const { content, type, name } = opts;

  // Page-index map: character offset in `content` -> 1-based page number.
  const pageAt: Array<{ start: number; page: number }> = [];
  if (opts.pages && opts.pages.length > 0) {
    let cursor = 0;
    for (let i = 0; i < opts.pages.length; i++) {
      const pageText = opts.pages[i];
      if (!pageText.trim()) continue;
      const idx = content.indexOf(pageText, cursor);
      if (idx >= 0) {
        pageAt.push({ start: idx, page: i + 1 });
        cursor = idx + pageText.length;
      }
    }
  }
  const pageForOffset = (offset: number): number | null => {
    if (pageAt.length === 0) return null;
    let page: number | null = null;
    for (const entry of pageAt) {
      if (entry.start <= offset) page = entry.page;
      else break;
    }
    return page;
  };

  // Chunk page-aware when pages are known so a boundary never splits a page
  // mapping: chunk within each page's text, keeping overlap small.
  const rawChunks: Array<{ text: string; offset: number }> = [];
  if (pageAt.length > 0) {
    for (const entry of pageAt) {
      const end = pageAt.find((e) => e.start > entry.start)?.start ?? content.length;
      const pageText = content.slice(entry.start, end);
      for (const piece of chunkText(pageText)) {
        const at = pageText.indexOf(piece);
        rawChunks.push({ text: piece, offset: at >= 0 ? entry.start + at : entry.start });
      }
    }
  } else {
    let searchFrom = 0;
    for (const piece of chunkText(content)) {
      const at = content.indexOf(piece, searchFrom);
      rawChunks.push({ text: piece, offset: at >= 0 ? at : searchFrom });
      searchFrom = at >= 0 ? at + 1 : searchFrom;
    }
  }

  const metadata: Record<string, unknown> = { ...(opts.metadata ?? {}) };
  const language = languageFor(name);
  if (language) metadata.language = language;
  metadata.wordCount = content.trim() ? content.trim().split(/\s+/).length : 0;
  metadata.lineCount = content ? content.split('\n').length : 0;
  if (pageAt.length > 0) metadata.pageCount = pageAt.length;

  if (type === 'code' && language) {
    const symbols = scanCodeSymbolsSafely(content);
    metadata.symbols = symbols.functions.length + symbols.classes.length;
    metadata.functions = symbols.functions;
    metadata.classes = symbols.classes;
    metadata.imports = symbols.imports;
  }

  const chunks: KnowledgeChunkRecord[] = [];
  for (let i = 0; i < rawChunks.length; i++) {
    const chunk = rawChunks[i].text;
    const { lineStart, lineEnd } = lineRange(content, chunk);
    const embedding = opts.embed ? await opts.embed(chunk) : [];
    const page = pageForOffset(rawChunks[i].offset);
    chunks.push({
      content: chunk,
      embedding: Array.isArray(embedding) && embedding.length > 0 ? embedding : [],
      chunkIndex: i,
      page: page ?? null,
      lineStart,
      lineEnd,
      header: detectHeader(chunk, type === 'text' ? 'text' : type),
      language: type === 'code' ? language : null,
      metadata: {},
    });
  }

  return {
    name,
    type,
    path: opts.path ?? null,
    url: opts.url ?? null,
    content,
    hash: sha256Hex(content),
    metadata,
    chunks,
    vectorReady: chunks.some((c) => c.embedding.length > 0),
  };
}