import fs from 'fs/promises';
import path from 'path';
import ignore, { Ignore } from 'ignore';

/**
 * Recursive directory ingestion with honest ignore support. Honours
 * .gitignore and .byaiignore files, plus built-in safety excludes that can
 * never be overridden: version-control metadata, node_modules, build output,
 * lockfiles (already derived from manifests) and anything secret-like
 * (.env*, credentials, keystores, private keys).
 */

export interface WalkOptions {
  maxFiles?: number;
  maxBytesPerFile?: number;
}

export interface FileCandidate {
  absPath: string;
  relPath: string;
  sizeBytes: number;
}

const BUILTIN_IGNORES: string[] = [
  '.git/',
  '.hg/',
  '.svn/',
  'node_modules/',
  'dist/',
  'build/',
  '.next/',
  '.nuxt/',
  'coverage/',
  '.cache/',
  'vendor/',
  '.venv/',
  'venv/',
  'target/',
  'out/',
  'bin/',
  'obj/',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'npm-shrinkwrap.json',
  'Pipfile.lock',
  'poetry.lock',
  'Gemfile.lock',
  'Cargo.lock',
  'composer.lock',
  'go.sum',
];

const SECRET_FILE_PATTERNS: RegExp[] = [
  /\.env(\.|$)/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.jks$/i,
  /\.keystore$/i,
  /\.p8$/i,
  /id_rsa$/i,
  /id_ed25519$/i,
  /\.htpasswd$/i,
  /\.npmrc$/i,
  /credential/i,
  /secret/i,
];

export function isSecretLike(relPath: string): boolean {
  return SECRET_FILE_PATTERNS.some((re) => re.test(relPath));
}

const SUPPORTED_EXTS = new Set([
  '.txt', '.md', '.markdown', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.html', '.htm', '.css', '.csv', '.tsv', '.yaml', '.yml', '.xml', '.log', '.ini',
  '.toml', '.pdf', '.docx', '.py', '.rs', '.go', '.java', '.cpp', '.c', '.h', '.hpp',
  '.cs', '.rb', '.php', '.swift', '.kt', '.sh', '.ps1', '.bash', '.sql', '.sol',
  '.prisma', '.graphql', '.vue',
]);

export function isSupportedExt(p: string): boolean {
  return SUPPORTED_EXTS.has(path.extname(p).toLowerCase());
}

async function readIgnoreFile(dir: string, file: string): Promise<string[]> {
  try {
    const content = await fs.readFile(path.join(dir, file), 'utf-8');
    return content
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
  } catch {
    return [];
  }
}

/**
 * Walk a directory recursively, returning supported files that are not
 * ignored. Respects nested .gitignore/.byaiignore files. Results are
 * deterministic (alphabetical) and capped.
 */
export async function walkDirectory(root: string, opts: WalkOptions = {}): Promise<FileCandidate[]> {
  const maxFiles = opts.maxFiles ?? 200;
  const maxBytes = opts.maxBytesPerFile ?? 512 * 1024;

  const rootPatterns = [
    ...BUILTIN_IGNORES,
    ...(await readIgnoreFile(root, '.byaiignore')),
    ...(await readIgnoreFile(root, '.gitignore')),
  ];
  const matchers: { matcher: Ignore; base: string }[] = [
    { matcher: ignore().add(rootPatterns), base: root },
  ];
  const entries: FileCandidate[] = [];

  const isIgnored = (relFromRoot: string): boolean => {
    for (const { matcher, base } of matchers) {
      const target = path.join(root, relFromRoot);
      const relToBase = path.relative(base, target).replace(/\\/g, '/');
      if (relToBase === '..' || relToBase.startsWith('../')) continue;
      if (matcher.ignores(relToBase)) return true;
    }
    return false;
  };

  const walk = async (dir: string): Promise<void> => {
    if (entries.length >= maxFiles) return;
    let names: import('fs').Dirent[];
    try {
      names = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const ent of names) {
      if (entries.length >= maxFiles) return;
      const abs = path.join(dir, ent.name);
      const rel = path.relative(root, abs).replace(/\\/g, '/');
      if (isIgnored(rel)) continue;
      if (isSecretLike(rel)) continue;
      if (ent.isDirectory()) {
        const sub = [
          ...BUILTIN_IGNORES,
          ...(await readIgnoreFile(abs, '.byaiignore')),
          ...(await readIgnoreFile(abs, '.gitignore')),
        ];
        if (sub.length > 0) matchers.push({ matcher: ignore().add(sub), base: abs });
        await walk(abs);
      } else if (ent.isFile()) {
        if (!isSupportedExt(rel)) continue;
        const st = await fs.stat(abs);
        if (st.size > maxBytes) continue;
        entries.push({ absPath: abs, relPath: rel, sizeBytes: st.size });
      }
    }
  };

  await walk(root);
  return entries;
}