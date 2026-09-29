import fs from 'fs/promises';
import path from 'path';
import { walkDirectory } from './dir-ingest';
import { languageFor, scanCodeSymbolsSafely } from './ingest';

/**
 * Project knowledge map: walks a workspace and produces an honest, compact
 * summary of the codebase (files, symbols, entry points). It is generated
 * from the real filesystem each time — never a mocked result. Used by
 * `byai project index` and fed to the agent as context.
 */

export interface ProjectIndexFile {
  path: string;
  language: string | null;
  sizeBytes: number;
  functions: string[];
  classes: string[];
  imports: string[];
}

export interface ProjectIndexResult {
  root: string;
  generatedAt: string;
  fileCount: number;
  totalBytes: number;
  languages: Record<string, number>;
  files: ProjectIndexFile[];
  entryPoints: string[];
  manifests: { path: string; kind: string }[];
  notes: string[];
}

const MANIFEST_NAMES = ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'pom.xml', 'composer.json'];
const ENTRY_HINTS = [
  'src/index.ts', 'src/main.ts', 'src/app.ts', 'index.ts', 'main.ts', 'index.js', 'main.js',
  'src/index.js', 'src/main.js', 'cli/src/index.ts', 'server.ts', 'app.ts', 'manage.py', 'src/main.rs', 'src/lib.rs',
];

export async function buildProjectIndex(root: string, opts: { maxFiles?: number } = {}): Promise<ProjectIndexResult> {
  const notes: string[] = [];
  const candidates = await walkDirectory(root, {
    maxFiles: opts.maxFiles ?? 300,
    maxBytesPerFile: 256 * 1024,
  });

  const languages: Record<string, number> = {};
  const files: ProjectIndexFile[] = [];
  const manifests: { path: string; kind: string }[] = [];
  let totalBytes = 0;

  for (const c of candidates) {
    const lang = languageFor(c.absPath);
    totalBytes += c.sizeBytes;
    if (lang) languages[lang] = (languages[lang] ?? 0) + 1;

    const base = path.basename(c.absPath);
    if (MANIFEST_NAMES.includes(base)) {
      manifests.push({ path: c.relPath, kind: base });
    }

    const isCode = lang && !['json', 'yaml', 'css', 'sql', 'toml', 'xml'].includes(lang);
    if (isCode) {
      try {
        const content = await fs.readFile(c.absPath, 'utf-8');
        const symbols = scanCodeSymbolsSafely(content);
        files.push({
          path: c.relPath,
          language: lang,
          sizeBytes: c.sizeBytes,
          functions: symbols.functions,
          classes: symbols.classes,
          imports: symbols.imports,
        });
      } catch {
        notes.push(`Could not read ${c.relPath}.`);
      }
    } else {
      files.push({
        path: c.relPath,
        language: lang,
        sizeBytes: c.sizeBytes,
        functions: [],
        classes: [],
        imports: [],
      });
    }
  }

  const filePaths = new Set(files.map((f) => f.path.replace(/\\/g, '/')));
  const entryPoints = ENTRY_HINTS.filter((p) => filePaths.has(p));
  if (files.length === 0) notes.push('No supported files found under the root (or all were ignored).');
  if (candidates.length >= (opts.maxFiles ?? 300)) notes.push('File cap reached — index is partial.');

  files.sort((a, b) => a.path.localeCompare(b.path));

  return {
    root,
    generatedAt: new Date().toISOString(),
    fileCount: files.length,
    totalBytes,
    languages,
    files,
    entryPoints,
    manifests,
    notes,
  };
}

export function renderProjectIndexMarkdown(index: ProjectIndexResult): string {
  const lines: string[] = [];
  lines.push(`# Project knowledge map: ${path.basename(index.root)}`);
  lines.push('');
  lines.push(`- Root: \`${index.root}\``);
  lines.push(`- Generated: ${index.generatedAt}`);
  lines.push(`- Files indexed: ${index.fileCount} (${index.totalBytes} bytes)`);
  lines.push(`- Languages: ${Object.entries(index.languages).map(([l, n]) => `${l}(${n})`).join(', ') || 'none'}`);
  if (index.entryPoints.length) lines.push(`- Entry points: ${index.entryPoints.map((e) => `\`${e}\``).join(', ')}`);
  if (index.manifests.length) lines.push(`- Manifests: ${index.manifests.map((m) => m.path).join(', ')}`);
  if (index.notes.length) {
    lines.push('');
    lines.push('## Notes');
    for (const n of index.notes) lines.push(`- ${n}`);
  }
  lines.push('');
  lines.push('## Files');
  for (const f of index.files) {
    const bits: string[] = [];
    if (f.language) bits.push(f.language);
    if (f.classes.length) bits.push(`classes: ${f.classes.slice(0, 8).join(', ')}`);
    if (f.functions.length) bits.push(`functions: ${f.functions.slice(0, 8).join(', ')}${f.functions.length > 8 ? ', …' : ''}`);
    lines.push(`- \`${f.path}\`${bits.length ? ` — ${bits.join(' | ')}` : ''}`);
  }
  lines.push('');
  return lines.join('\n');
}