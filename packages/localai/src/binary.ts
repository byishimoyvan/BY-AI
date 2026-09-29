import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Locating the Ollama executable.
 *
 * Ollama is installed in different places depending on how it was obtained
 * (per-user installer, machine-wide installer, winget, portable zip, or a
 * manual download), so we check the documented install locations and PATH
 * rather than hardcoding one guess.
 */

export const OLLAMA_BINARY_ENV = 'OLLAMA_BINARY';

/** Directories Ollama's own Windows installer uses, in priority order. */
export function candidateBinaryPaths(): string[] {
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
  const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';

  return [
    path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe'),
    path.join(programFiles, 'Ollama', 'ollama.exe'),
    path.join(programFilesX86, 'Ollama', 'ollama.exe'),
    // Portable/zip installs are often unpacked next to the app or in downloads.
    path.join(localAppData, 'Ollama', 'ollama.exe'),
  ];
}

function isExecutableFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function pathDirs(): string[] {
  const raw = process.env.PATH ?? '';
  return raw
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
}

/**
 * Every ollama executable we can find, most specific first.
 *
 * An explicitly set OLLAMA_BINARY is an override, not a hint: whoever set it
 * (a power user, a portable install, the test suite) is saying "manage THIS
 * runtime". If that path does not exist, the honest answer is "not installed"
 * — silently falling back to an Ollama found on PATH would run installs and
 * removals against a binary the caller never chose. Tests rely on this to
 * stay hermetic: they must never reach the user's real Ollama by accident.
 */
export function findOllamaBinaries(): string[] {
  const explicit = process.env[OLLAMA_BINARY_ENV]?.trim();
  if (explicit) {
    const resolved = path.resolve(explicit);
    return isExecutableFile(resolved) ? [resolved] : [];
  }
  const found: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string | null | undefined): void => {
    if (!candidate) return;
    const resolved = path.resolve(candidate);
    if (seen.has(resolved)) return;
    if (!isExecutableFile(resolved)) return;
    seen.add(resolved);
    found.push(resolved);
  };

  add(process.env[OLLAMA_BINARY_ENV]);
  for (const dir of pathDirs()) add(path.join(dir, 'ollama.exe'));
  for (const candidate of candidateBinaryPaths()) add(candidate);

  return found;
}

/** The executable BY AI should manage, or undefined when Ollama is absent. */
export function findOllamaBinary(): string | undefined {
  return findOllamaBinaries()[0];
}

const VERSION_TIMEOUT_MS = 10_000;

/**
 * The version string Ollama prints, e.g. `ollama version is 0.5.7`.
 * Returns undefined instead of guessing when the call fails.
 */
export function ollamaVersion(binary: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      binary,
      ['--version'],
      { timeout: VERSION_TIMEOUT_MS, windowsHide: true, ...spawnOptionsFor(binary) },
      (err, stdout, stderr) => {
        const raw = `${stdout ?? ''}${stderr ?? ''}`.trim();
        if (err && !raw) {
          resolve(undefined);
          return;
        }
        const match = raw.match(/(\d+\.\d+\.\d+[^\s]*)/);
        resolve(match ? match[1] : raw || undefined);
      }
    );
  });
}

/** Where Ollama keeps model blobs by default. */
export function ollamaModelsDir(): string {
  return process.env.OLLAMA_MODELS ?? path.join(os.homedir(), '.ollama', 'models');
}

/**
 * True for a Windows batch wrapper (.bat/.cmd).
 *
 * Node cannot execute these directly: the Win32 CreateProcess call fails with
 * EINVAL because a batch file is not a real executable. They must go through
 * cmd.exe, which is what `shell: true` does. Ollama normally ships ollama.exe,
 * but package-manager shims and hand-rolled wrappers can be batch files, so we
 * handle them rather than failing with a bare EINVAL.
 */
export function isWindowsBatchFile(file: string): boolean {
  return /\.(bat|cmd)$/i.test(file);
}

/** The spawn options needed to launch this executable on this platform. */
export function spawnOptionsFor(file: string): { shell: boolean } {
  return { shell: process.platform === 'win32' && isWindowsBatchFile(file) };
}

/**
 * Rejects model names that are not plain Ollama tags.
 *
 * This is a security control, not cosmetics. Batch files are launched through
 * cmd.exe, and an unvalidated name like `x & del /q C:\` would be executed as a
 * second command. Every name that reaches a spawn goes through here first, and
 * the allowed characters are exactly what an Ollama tag can contain.
 */
const SAFE_MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;

export function isSafeModelName(name: string): boolean {
  return SAFE_MODEL_NAME.test(name);
}

export function assertSafeModelName(name: string): string {
  const trimmed = name.trim();
  if (!isSafeModelName(trimmed)) {
    throw new Error(
      `"${name}" is not a valid model name. Use a tag like qwen2.5:0.5b (letters, numbers, dot, dash, slash, colon).`
    );
  }
  return trimmed;
}
