import fs from 'fs';
import path from 'path';
import { app } from 'electron';
import { IS_PACKAGED, PROJECT_ROOT, WORKSPACE_ROOT, loadDotenv } from './env';
import type { BYAIRuntime } from '@by-ai-lab/runtime';
import { pushBootLog } from './boot-log';

type RuntimeModule = { BYAIRuntime: typeof import('@by-ai-lab/runtime').BYAIRuntime };

let runtimeModule: RuntimeModule | null = null;
let runtimePromise: Promise<BYAIRuntime> | null = null;
let runtimeInstance: BYAIRuntime | null = null;

/**
 * Loads the bundled runtime on demand.
 *
 * The build emits dist/main/runtime.cjs, which inlines the very same
 * @by-ai-lab/* workspace packages the CLI loads, so there is exactly ONE BY AI
 * engine and no second implementation. Loading it lazily keeps startup fast and
 * turns a broken build into a readable error instead of a main-process crash.
 */
function loadRuntimeModule(): RuntimeModule {
  if (runtimeModule) return runtimeModule;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    runtimeModule = require('./runtime.cjs') as RuntimeModule;
    if (typeof runtimeModule?.BYAIRuntime?.create !== 'function') {
      throw new Error('runtime.cjs did not export a usable BYAIRuntime');
    }
    return runtimeModule;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    pushBootLog('error', `BY AI runtime bundle failed to load: ${message}`);
    throw new Error(
      `The BY AI runtime could not be loaded (${message}). ` +
        `Reinstall BY AI, or run \`npm run desktop:build\` in ${PROJECT_ROOT}.`
    );
  }
}

/**
 * The single BY AI runtime instance behind the desktop window.
 */
export async function getRuntime(): Promise<BYAIRuntime> {
  if (runtimeInstance) return runtimeInstance;
  if (!runtimePromise) {
    runtimePromise = (async () => {
      loadDotenv();
      // A packaged app has no repo .env; point the runtime at the Windows
      // user-data workspace unless the launcher/dev checkout set one.
      if (process.env.BYAI_WORKSPACE_ROOT === undefined) {
        process.env.BYAI_WORKSPACE_ROOT = WORKSPACE_ROOT;
      }
      const { BYAIRuntime: Runtime } = loadRuntimeModule();
      const started = Date.now();
      const instance = await Runtime.create({ env: process.env });
      runtimeInstance = instance;
      pushBootLog(
        'info',
        `BY AI runtime ready in ${Date.now() - started}ms (${instance.databaseStatusLabel}). ` +
          `${IS_PACKAGED ? 'installed app' : 'source checkout'} · workspace ${WORKSPACE_ROOT}`
      );
      return instance;
    })().catch((err) => {
      runtimePromise = null;
      throw err;
    });
  }
  return runtimePromise;
}

export function peekRuntime(): BYAIRuntime | null {
  return runtimeInstance;
}

/** Electron/Node versions, for the About panel and `byai doctor`. */
export function desktopVersions(): { electron: string; chrome: string; node: string } {
  const chrome = process.versions.chrome ?? 'unknown';
  return { electron: process.versions.electron ?? 'unknown', chrome, node: process.versions.node };
}

/**
 * One source of truth for the version: the installed package manifest. In a
 * packaged build that is the app's own package.json inside the asar, and in
 * development it is the desktop workspace manifest — never two hardcoded
 * version strings that can drift apart.
 */
export function desktopAppVersion(): string {
  const candidates = IS_PACKAGED
    ? [path.join(process.resourcesPath, 'app.asar', 'package.json'), path.join(__dirname, '..', '..', 'package.json')]
    : [path.join(PROJECT_ROOT, 'apps', 'desktop', 'package.json')];
  for (const file of candidates) {
    try {
      const pkg = JSON.parse(fs.readFileSync(file, 'utf-8'));
      if (pkg?.version) return String(pkg.version);
    } catch {
      /* try the next candidate */
    }
  }
  return app.getVersion() || '0.0.0';
}

export function desktopAppName(): string {
  return app.getName() || 'BY AI';
}

/**
 * When THIS build was produced: the main-process bundle's own mtime. In dev
 * this tracks the last `npm run desktop:build`; in a packaged app it tracks
 * the last install/refresh — exactly what makes a stale install obvious
 * (the Sep-26-asar-shadowing-newer-launches incident).
 */
export function desktopBuildDate(): string {
  try {
    const stat = fs.statSync(__dirname);
    return stat.mtime.toISOString();
  } catch {
    return 'unknown';
  }
}
