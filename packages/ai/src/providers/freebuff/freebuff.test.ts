import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { detectFreebuff } from './freebuff';

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

/** Installs a fake `freebuff.cmd` on PATH and returns the bin directory. */
async function withFakeFreebuff(version = '9.9.9'): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byai-fake-bin-'));
  tmpDirs.push(dir);
  fs.writeFileSync(path.join(dir, 'freebuff.cmd'), `@echo off\r\necho v${version}\r\n`);
  return dir;
}

function envWithBin(binDir: string): Record<string, string | undefined> {
  return { ...(process.env as Record<string, string | undefined>), PATH: `${binDir};${process.env.PATH}` };
}

describe('detectFreebuff (real binary probe, no faking)', () => {
  it('reports installed + version when the binary responds', async () => {
    const binDir = await withFakeFreebuff('9.9.9');
    const info = await detectFreebuff({ env: envWithBin(binDir) });
    expect(info.installed).toBe(true);
    expect(info.version).toBe('9.9.9');
  });

  it('reports not installed when no freebuff binary is on PATH', async () => {
    const clean = { ...process.env, PATH: 'C:\\Windows\\System32' };
    const info = await detectFreebuff({ env: clean });
    expect(info.installed).toBe(false);
  });

  it('never claims an auth state it cannot verify (interactive login required)', async () => {
    const binDir = await withFakeFreebuff('9.9.9');
    const info = await detectFreebuff({ env: envWithBin(binDir) });
    expect(info.installed).toBe(true);
    expect(info.authState).toBe('requires_interactive_login');
    expect(info.detail).toMatch(/interactive/);
  });
});