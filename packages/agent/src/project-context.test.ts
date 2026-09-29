import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { readProjectContext, PROJECT_CONTEXT_FILES } from './project-context';

describe('readProjectContext', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byai-ctx-'));
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort
    }
  });

  it('reads only real files that exist', () => {
    fs.writeFileSync(path.join(dir, 'README.md'), 'hello-agent project');
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name": "hello-agent"}');
    const ctx = readProjectContext(dir);
    expect(ctx).toContain('--- README.md ---');
    expect(ctx).toContain('hello-agent project');
    expect(ctx).toContain('--- package.json ---');
    expect(ctx).not.toContain('--- tsconfig.json ---');
  });

  it('returns empty string for a directory with no recognized files', () => {
    fs.writeFileSync(path.join(dir, 'untracked.txt'), 'x');
    expect(readProjectContext(dir)).toBe('');
  });

  it('skips files larger than the limit', () => {
    const big = Buffer.alloc(32 * 1024, 'x').toString();
    fs.writeFileSync(path.join(dir, 'package.json'), big);
    expect(readProjectContext(dir)).toBe('');
  });

  it('covers the documented project files', () => {
    for (const f of ['package.json', 'README.md', '.gitignore', 'tsconfig.json', 'requirements.txt', 'Dockerfile', '.env.example']) {
      expect(PROJECT_CONTEXT_FILES).toContain(f);
    }
  });
});