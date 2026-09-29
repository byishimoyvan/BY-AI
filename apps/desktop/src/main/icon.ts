import fs from 'fs';
import path from 'path';
import { app, nativeImage } from 'electron';
import { IS_PACKAGED, PROJECT_ROOT } from './env';
import { pushBootLog } from './boot-log';

/**
 * Resolves the BY AI icon files.
 *
 * The artwork is the project's real logo: `apps/desktop/scripts/make-icons.ps1`
 * renders it into every size Windows asks for. In development those files sit in
 * the repo build folder; a packaged install gets them copied to
 * `resources/build` by the `extraResources` entry in package.json, so a normal
 * user never needs the source tree.
 */
function iconDir(): string {
  const candidates = IS_PACKAGED
    ? [path.join(process.resourcesPath, 'build'), path.join(process.resourcesPath, 'app.asar.unpacked', 'build')]
    : [path.join(PROJECT_ROOT, 'apps', 'desktop', 'build')];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'icon.ico'))) return dir;
  }
  return candidates[0];
}

export function iconPath(name = 'icon.ico'): string {
  return path.join(iconDir(), name);
}

/**
 * The window/taskbar icon. Electron uses a nativeImage on Windows, which is
 * what makes Alt-Tab and the taskbar show the BY AI logo instead of a generic
 * Electron default.
 *
 * Every failure path here returns null instead of throwing. A missing or
 * unreadable icon must never stop the app from starting - the user would be
 * left with no window and no explanation, which is exactly the failure this
 * function is documented to prevent.
 */
export function appIcon(): Electron.NativeImage | null {
  try {
    for (const name of ['icon.ico', 'icon-256.png', 'icon-64.png', 'icon-32.png']) {
      const file = iconPath(name);
      if (!fs.existsSync(file)) continue;
      const image = nativeImage.createFromPath(file);
      if (image.isEmpty()) {
        pushBootLog('warn', `Icon ${name} was present but could not be decoded; skipping it.`);
        continue;
      }
      return image.resize({ width: 256, height: 256 });
    }
    pushBootLog('warn', `No BY AI icon found (looked in ${iconDir()}); using the default window icon.`);
    return null;
  } catch (err) {
    pushBootLog('warn', `Could not load the BY AI window icon: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/**
 * Windows groups taskbar buttons and notification icons by AppUserModelID. A
 * packaged build gets this from the installer; setting it explicitly keeps
 * dev and installed runs consistent, and stops Windows from showing "electron"
 * in the taskbar tooltip.
 */
export function applyAppIdentity(): void {
  try {
    app.setAppUserModelId('com.by-ai-lab.desktop');
  } catch {
    /* not fatal: Windows falls back to the executable name */
  }
}
