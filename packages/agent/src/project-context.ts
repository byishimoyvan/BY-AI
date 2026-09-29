import fs from 'fs';
import path from 'path';

/**
 * Project context observation for the agent. Scans the REAL project files in
 * the workspace and returns a short, human-readable summary the model can use
 * as grounding. Everything returned is actually read from disk — nothing is
 * invented. Only small files are read; binary/large files are skipped.
 */
export const PROJECT_CONTEXT_FILES = [
  'package.json',
  'README.md',
  '.gitignore',
  'tsconfig.json',
  'vite.config.ts',
  'next.config.js',
  'astro.config.mjs',
  'requirements.txt',
  'pyproject.toml',
  'Cargo.toml',
  'go.mod',
  'Dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  '.env.example',
];

const MAX_BYTES = 16 * 1024;

export function readProjectContext(root: string): string {
  const parts: string[] = [];
  for (const name of PROJECT_CONTEXT_FILES) {
    const target = path.join(root, name);
    try {
      const stat = fs.statSync(target);
      if (!stat.isFile() || stat.size > MAX_BYTES) continue;
      const content = fs.readFileSync(target, 'utf-8').trim();
      if (!content) continue;
      parts.push(`--- ${name} ---\n${content.slice(0, MAX_BYTES)}`);
    } catch {
      // file absent or unreadable — skip (honest: we only report what exists)
    }
  }
  return parts.join('\n\n');
}