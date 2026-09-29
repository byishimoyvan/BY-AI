import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { killTree } from '@by-ai-lab/executor';
import { PROJECT_ROOT } from './bootstrap';

export interface DaemonInfo {
  pid: number;
  startedAt: string;
}

function daemonFile(): string {
  return path.join(PROJECT_ROOT, 'workspace', 'temp', 'daemon.json');
}

export function daemonInfo(): DaemonInfo | null {
  try {
    const raw = JSON.parse(fs.readFileSync(daemonFile(), 'utf-8'));
    if (raw && typeof raw.pid === 'number' && raw.startedAt) return raw;
    return null;
  } catch {
    return null;
  }
}

/** True when the recorded PID is still alive. */
export function daemonRunning(): boolean {
  const info = daemonInfo();
  if (!info) return false;
  try {
    process.kill(info.pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Launch the local runtime as a detached background daemon. Returns once the
 * daemon has written its pid file (or after a short wait if it failed).
 */
export function startDaemon(): { ok: boolean; info?: DaemonInfo; reason?: string } {
  const existing = daemonInfo();
  if (existing && daemonRunning()) {
    return { ok: false, reason: `Runtime daemon already running (pid ${existing.pid}).` };
  }

  const tsxCli = path.join(PROJECT_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const entry = path.join(PROJECT_ROOT, 'cli', 'src', 'daemon-process.ts');
  if (!fs.existsSync(tsxCli)) {
    return { ok: false, reason: 'tsx not found; run `npm install` at the project root.' };
  }

  const child = spawn(process.execPath, [tsxCli, entry], {
    cwd: PROJECT_ROOT,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, BYAI_PROJECT_ROOT: PROJECT_ROOT },
  });
  child.unref();

  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const info = daemonInfo();
    if (info) {
      const alive = (() => {
        try {
          process.kill(info.pid, 0);
          return true;
        } catch {
          return false;
        }
      })();
      if (alive) return { ok: true, info };
    }
    sleep(150);
  }
  return { ok: false, reason: 'Daemon did not report a pid file in time (see workspace/logs).' };
}

export function stopDaemon(): { ok: boolean; reason?: string } {
  const info = daemonInfo();
  if (!info) return { ok: false, reason: 'No daemon pid file found.' };
  killTree(info.pid);
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    try {
      process.kill(info.pid, 0);
      sleep(150);
    } catch {
      try {
        fs.unlinkSync(daemonFile());
      } catch {
        /* ignore */
      }
      return { ok: true };
    }
  }
  return { ok: false, reason: `Process ${info.pid} did not exit in time.` };
}

function sleep(ms: number) {
  const end = Date.now() + ms;
  // eslint-disable-next-line no-empty
  while (Date.now() < end) { /* busy poll is fine for short waits */ }
}

export { daemonFile };