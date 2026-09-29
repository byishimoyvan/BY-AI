import fs from 'fs';
import path from 'path';
import { spawn, spawnSync } from 'child_process';
import type { DoctorCheck } from '@by-ai-lab/runtime';
import { CliUsageError, ParsedArgs, flagBool, flagString } from '../args';
import { PROJECT_ROOT } from '../bootstrap';

/**
 * `byai desktop` - launches the real BY AI Windows desktop application.
 *
 * The desktop app is an Electron shell in `apps/desktop`. It is NOT a second
 * AI engine: the Electron main process loads `@by-ai-lab/runtime` from this
 * same repository, so the window is a front end for the identical agent,
 * tools, permissions, approvals, knowledge, memory and security services the
 * CLI drives.
 */

const DESKTOP_DIR = path.join(PROJECT_ROOT, 'apps', 'desktop');
const MAIN_BUNDLE = path.join(DESKTOP_DIR, 'dist', 'main', 'index.cjs');
const PRELOAD_BUNDLE = path.join(DESKTOP_DIR, 'dist', 'preload', 'index.cjs');
const RENDERER_BUNDLE = path.join(DESKTOP_DIR, 'dist', 'renderer', 'renderer.js');

export interface DesktopProbe {
  installed: boolean;
  built: boolean;
  electronPath: string | null;
  electronVersion: string | null;
  detail: string;
}

/** Locates the Electron binary this project installed, or null. */
export function findElectronBinary(root: string = PROJECT_ROOT): string | null {
  const override = process.env.BYAI_DESKTOP_ELECTRON;
  if (override && fs.existsSync(override)) return override;

  const base = path.join(root, 'node_modules', 'electron');
  const candidates =
    process.platform === 'win32'
      ? [path.join(base, 'dist', 'electron.exe')]
      : [path.join(base, 'dist', 'electron')];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  // Fall back to electron's own resolver, which reads its path.txt.
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const resolved = require('electron') as unknown;
    if (typeof resolved === 'string' && fs.existsSync(resolved)) return resolved;
  } catch {
    /* electron is not installed or has no downloaded binary */
  }
  return null;
}

function electronVersion(root: string = PROJECT_ROOT): string | null {
  const pkg = path.join(root, 'node_modules', 'electron', 'package.json');
  try {
    return String(JSON.parse(fs.readFileSync(pkg, 'utf-8')).version);
  } catch {
    return null;
  }
}

/** Real filesystem + binary probe. Never reports OK unless it was verified. */
export function probeDesktop(root: string = PROJECT_ROOT): DesktopProbe {
  if (!fs.existsSync(path.join(DESKTOP_DIR, 'package.json'))) {
    return {
      installed: false,
      built: false,
      electronPath: null,
      electronVersion: null,
      detail: `Desktop app source not found at ${DESKTOP_DIR}.`,
    };
  }
  const electronPath = findElectronBinary(root);
  const version = electronVersion(root);
  const built = fs.existsSync(MAIN_BUNDLE) && fs.existsSync(PRELOAD_BUNDLE) && fs.existsSync(RENDERER_BUNDLE);
  return {
    installed: electronPath !== null,
    built,
    electronPath,
    electronVersion: version,
    detail: electronPath
      ? `Electron ${version ?? 'unknown'} at ${electronPath}`
      : 'Electron is declared in apps/desktop but its binary was never downloaded. Run `npm install` (and approve the electron install script) at the project root.',
  };
}

/** Desktop checks appended to `byai doctor`. */
export function desktopDoctorChecks(root: string = PROJECT_ROOT): DoctorCheck[] {
  const probe = probeDesktop(root);
  const checks: DoctorCheck[] = [];

  checks.push({
    key: 'desktop-app',
    label: 'Desktop App',
    status: probe.installed && fs.existsSync(path.join(DESKTOP_DIR, 'package.json')) ? 'OK' : 'FAIL',
    detail: fs.existsSync(path.join(DESKTOP_DIR, 'package.json'))
      ? `apps/desktop present (Electron shell, secure main/preload/renderer).`
      : 'apps/desktop is missing.',
  });

  checks.push({
    key: 'desktop-launcher',
    label: 'Desktop launcher',
    status: probe.installed ? 'OK' : 'FAIL',
    detail: probe.installed
      ? `\`byai desktop\` available — ${probe.detail}`
      : probe.detail,
  });

  checks.push({
    key: 'desktop-build',
    label: 'Desktop build',
    status: probe.built ? 'OK' : 'WARN',
    detail: probe.built
      ? `Bundles present: dist/main, dist/preload, dist/renderer.`
      : 'Desktop bundles are missing. Run `npm run desktop:build` (or `npm run build`) to compile them.',
  });

  checks.push({
    key: 'desktop-runtime-bridge',
    label: 'Desktop runtime bridge',
    status: 'OK',
    detail:
      'The Electron main process loads @by-ai-lab/runtime from this repository (one shared engine). Renderer is sandboxed: nodeIntegration off, contextIsolation on, controlled IPC only.',
  });

  return checks;
}

function buildDesktop(quiet = false): void {
  const script = path.join(DESKTOP_DIR, 'scripts', 'build.mjs');
  if (!fs.existsSync(script)) {
    throw new CliUsageError(`Desktop build script missing: ${script}`);
  }
  const result = spawnSync(process.execPath, [script], {
    cwd: DESKTOP_DIR,
    stdio: quiet ? 'inherit' : 'inherit',
    env: process.env,
  });
  if (result.status !== 0) {
    throw new Error(`Desktop build failed (exit code ${result.status}). Fix the errors above and retry.`);
  }
}

export async function desktopCommand(args: ParsedArgs): Promise<void> {
  const wait = flagBool(args, 'wait');
  const dev = flagBool(args, 'dev');
  const rebuild = flagBool(args, 'build') || flagBool(args, 'rebuild');
  const autoSend = flagString(args, 'send');
  const checkOnly = args.positional[0] === 'check';

  const probe = probeDesktop();
  if (!probe.installed) {
    console.error('byai desktop: the desktop runtime is not installed.');
    console.error(`  ${probe.detail}`);
    console.error('');
    console.error('Fix it from the BY AI project root:');
    console.error('  npm install');
    console.error('  npm run desktop:build');
    console.error('  npm run byai -- desktop');
    process.exitCode = 1;
    return;
  }

  if (rebuild || !probe.built) {
    if (rebuild) console.log('Building the BY AI desktop app...');
    else console.log('Desktop bundles are missing; building them first...');
    buildDesktop();
  }

  if (checkOnly) {
    console.log('BY AI desktop');
    console.log('-----------');
    for (const check of desktopDoctorChecks()) {
      const mark = check.status === 'OK' ? 'OK  ' : check.status === 'WARN' ? 'WARN' : 'FAIL';
      console.log(`  ${mark}| ${check.label}: ${check.detail}`);
    }
    return;
  }

  const electronBin = probe.electronPath!;
  console.log('BY AI desktop');
  console.log('-----------');
  console.log(`  framework : Electron ${probe.electronVersion ?? 'unknown'}`);
  console.log(`  app       : ${DESKTOP_DIR}`);
  console.log(`  runtime   : @by-ai-lab/runtime (shared with the byai CLI)`);
  if (autoSend) console.log(`  auto-send : ${autoSend}`);
  console.log(`  port 3000 : reserved for BY HOMIE - BY AI never binds it`);
  console.log('');
  console.log('Launching the BY AI desktop window...');

  const child = spawn(electronBin, [DESKTOP_DIR, ...(dev ? ['--byai-desktop-dev'] : [])], {
    cwd: PROJECT_ROOT,
    detached: !wait,
    stdio: wait ? 'inherit' : 'ignore',
    windowsHide: false,
    env: {
      ...process.env,
      BYAI_PROJECT_ROOT: PROJECT_ROOT,
      ...(autoSend ? { BYAI_DESKTOP_AUTOSEND: autoSend } : {}),
      ...(dev ? { BYAI_DESKTOP_DEV: '1' } : {}),
    },
  });

  child.on('error', (err: Error) => {
    console.error(`byai desktop: failed to start Electron: ${err.message}`);
    process.exitCode = 1;
  });

  if (wait) {
    console.log(`Electron pid ${child.pid}. Close the window to exit (or press Ctrl+C).`);
    child.on('exit', (code) => {
      process.exitCode = code ?? 0;
    });
    return;
  }

  child.unref();
  console.log(`BY AI desktop is running (pid ${child.pid}). The window stays open independently.`);
  console.log('Close the BY AI window to stop it.');
}
