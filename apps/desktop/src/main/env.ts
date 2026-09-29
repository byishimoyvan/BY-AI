import fs from 'fs';
import os from 'os';
import path from 'path';
import { app } from 'electron';

/**
 * Locates the BY AI project root and loads the project `.env`.
 *
 * Resolution order:
 *   1. `BYAI_PROJECT_ROOT` - set by the `byai desktop` launcher, so the
 *      desktop app always talks to the same runtime the CLI uses.
 *   2. Walk up from this file looking for the repo marker
 *      (`package.json` with the `by-ai-lab` name AND `cli/bin/byai.cjs`).
 *      Works both from `apps/desktop/dist/main` and from a packaged asar.
 */
export function resolveProjectRoot(startDir: string): string | null {
  let dir = startDir;
  for (let i = 0; i < 12; i += 1) {
    const pkg = path.join(dir, 'package.json');
    if (fs.existsSync(pkg) && fs.existsSync(path.join(dir, 'cli', 'bin', 'byai.cjs'))) {
      try {
        if (JSON.parse(fs.readFileSync(pkg, 'utf-8'))?.name === 'by-ai-lab') return dir;
      } catch {
        /* unreadable package.json: keep walking */
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** True when running from a packaged build rather than the dev checkout. */
export const IS_PACKAGED: boolean = app.isPackaged;

/**
 * The project root, used for developer messages and the optional repo `.env`.
 *
 * A packaged install deliberately does NOT search for a source checkout. Two
 * reasons: an installed copy must work on a machine that has never seen this
 * repository, and silently adopting a random `BY AI` folder found by walking up
 * from the install directory would tie the installed app's settings and data to
 * an unrelated tree. In an installed build the root is simply the app's own
 * install folder, which contains no `.env`, so `loadDotenv` is a no-op.
 */
export const PROJECT_ROOT: string = process.env.BYAI_PROJECT_ROOT
  ? process.env.BYAI_PROJECT_ROOT
  : IS_PACKAGED
    ? path.dirname(app.getPath('exe'))
    : resolveProjectRoot(__dirname) || path.resolve(__dirname, '..', '..', '..', '..');

/**
 * Where BY AI keeps user data in a real Windows installation.
 *
 * A packaged build has no source tree, so it must not fall back to a path
 * inside the app folder. Windows conventions are used instead:
 *   %APPDATA%\BY AI\workspace   (roaming: settings, conversations, knowledge)
 *   %LOCALAPPDATA%\BY AI       (machine-local caches)
 * Nothing user-specific is ever hardcoded, so this works for any Windows
 * account name.
 */
export function windowsDataDir(kind: 'roaming' | 'local'): string {
  const base =
    kind === 'local'
      ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
      : process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(base, 'BY AI');
}

/**
 * The workspace the runtime should use. In development (and when launched by
 * `byai desktop`) this is the repository workspace so the CLI and the desktop
 * app share one runtime. A packaged install gets its own workspace under
 * %APPDATA%, so it works on a machine with no source checkout at all.
 */
export const WORKSPACE_ROOT: string = process.env.BYAI_WORKSPACE_ROOT || path.join(windowsDataDir('roaming'), 'workspace');

/** dotenv-lite: existing environment variables always win. */
export function loadDotenv(root: string = PROJECT_ROOT): void {
  const file = path.join(root, '.env');
  if (!fs.existsSync(file)) return;
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf-8');
  } catch {
    return;
  }
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!key) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length > 1) ||
      (value.startsWith("'") && value.endsWith("'") && value.length > 1)
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}
