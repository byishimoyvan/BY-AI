import { execFile, spawn } from 'child_process';
import { assertSafeModelName, spawnOptionsFor } from './binary';
import { isEmbeddingModel, isVisionModel, normalizeModelName } from './catalog';
import { delay } from './server';
import { InstalledModel, PullProgress } from './types';
import { RuntimeModel } from './server';

const CLI_TIMEOUT_MS = 30_000;

/** Merges what the runtime reported with what our catalog knows about a tag. */
export function toInstalledModels(models: RuntimeModel[]): InstalledModel[] {
  return models.map((model) => {
    const entry: InstalledModel = { name: model.name };
    if (model.sizeBytes !== undefined) entry.sizeBytes = model.sizeBytes;
    if (model.parameterSize) entry.parameterSize = model.parameterSize;
    if (model.quantization) entry.quantization = model.quantization;
    if (model.family) entry.family = model.family;
    if (model.modifiedAt) entry.modifiedAt = model.modifiedAt;
    if (isVisionModel(model.name)) entry.vision = true;
    if (isEmbeddingModel(model.name)) entry.embeddings = true;
    return entry;
  });
}

/**
 * Lists installed models using the runtime's own CLI.
 *
 * The HTTP probe is the primary source (it works even when the CLI is missing),
 * so this is only used to confirm and to enrich. A failure here is never fatal.
 */
export function listModelsWithCli(binary: string): Promise<string[]> {
  return new Promise((resolve) => {
    execFile(binary, ['list'], { timeout: CLI_TIMEOUT_MS, windowsHide: true, ...spawnOptionsFor(binary) }, (err, stdout) => {
      if (err) {
        resolve([]);
        return;
      }
      const names = stdout
        .split(/\r?\n/)
        .slice(1) // drop the NAME/ID/SIZE/MODIFIED header
        .map((line) => line.trim().split(/\s+/)[0])
        .filter((name): name is string => Boolean(name) && name !== 'NAME');
      resolve(names);
    });
  });
}

export async function removeModel(binary: string, name: string): Promise<void> {
  const target = assertSafeModelName(normalizeModelName(name));
  await new Promise<void>((resolve, reject) => {
    execFile(binary, ['rm', target], { timeout: 120_000, windowsHide: true, ...spawnOptionsFor(binary) }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`${stderr || stdout || err.message}`.trim()));
        return;
      }
      resolve();
    });
  });
}

export interface PullOptions {
  binary: string;
  model: string;
  onProgress?: (progress: PullProgress) => void;
  onLog?: (line: string) => void;
}

/**
 * Pulls a model, reporting real progress.
 *
 * Ollama prints a rolling status line plus `downloading <digest> NN%` markers.
 * We surface exactly those percentages rather than inventing a fake smooth
 * bar, because a progress indicator that lies is worse than none.
 */
export function pullModel(options: PullOptions): Promise<PullProgress> {
  let model: string;
  try {
    model = assertSafeModelName(normalizeModelName(options.model));
  } catch (err) {
    // Reject rather than throw synchronously, so callers only need one path.
    return Promise.reject(err instanceof Error ? err : new Error(String(err)));
  }

  return new Promise<PullProgress>((resolve, reject) => {
    const child = spawn(options.binary, ['pull', model], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...spawnOptionsFor(options.binary),
    });

    let lastPercent: number | undefined;
    let alreadyPresent = false;
    let buffer = '';

    const emit = (status: string, extra: Partial<PullProgress> = {}): void => {
      options.onProgress?.({ model, status, done: false, ...extra });
    };

    const handleLine = (line: string): void => {
      const trimmed = line.trim();
      if (!trimmed) return;
      options.onLog?.(trimmed);
      if (/already exists/i.test(trimmed)) alreadyPresent = true;

      const percentMatch = trimmed.match(/(\d{1,3})%/);
      if (percentMatch) {
        const percent = Math.min(100, Number(percentMatch[1]));
        lastPercent = percent;
        const downloading = /downloading|pulling/i.test(trimmed) ? 'downloading' : trimmed;
        emit(downloading, { percent });
        return;
      }
      if (/^success/i.test(trimmed) || /writing manifest/i.test(trimmed)) {
        emit(trimmed, { percent: 100 });
        return;
      }
      emit(trimmed);
    };

    const relay = (chunk: Buffer): void => {
      buffer += chunk.toString();
      // Ollama redraws the progress bar with \r, so split on both.
      const parts = buffer.split(/\r\n|\r|\n/);
      buffer = parts.pop() ?? '';
      for (const part of parts) handleLine(part);
    };

    child.stdout?.on('data', relay);
    child.stderr?.on('data', relay);

    child.on('error', (err) => {
      reject(new Error(`Could not run the Ollama CLI: ${err.message}`));
    });

    child.on('exit', (code) => {
      if (buffer.trim()) handleLine(buffer);
      if (code === 0 || alreadyPresent) {
        const status = alreadyPresent && code !== 0 ? 'already installed' : 'installed';
        const done: PullProgress = { model, status, percent: 100, done: true };
        options.onProgress?.(done);
        resolve(done);
        return;
      }
      const failure: PullProgress = {
        model,
        status: 'failed',
        done: true,
        ...(lastPercent !== undefined ? { percent: lastPercent } : {}),
        error: `Ollama exited with code ${code ?? 'none'}.`,
      };
      options.onProgress?.(failure);
      reject(new Error(failure.error));
    });
  });
}

/** Waits for a model to appear in the runtime's list after a pull. */
export async function waitForModel(
  probe: () => Promise<{ running: boolean; models: RuntimeModel[] }>,
  model: string,
  timeoutMs = 20_000
): Promise<boolean> {
  const target = normalizeModelName(model).toLowerCase();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await probe();
    if (result.running && result.models.some((m) => m.name.toLowerCase() === target)) return true;
    await delay(500);
  }
  return false;
}
