import fs from 'fs';
import path from 'path';
import { findOllamaBinary, ollamaModelsDir, ollamaVersion } from './binary';
import { DEFAULT_MODEL, MODEL_CATALOG, normalizeModelName } from './catalog';
import { DEFAULT_OLLAMA_BASE_URL } from './defaults';
import { DownloadProgress, LocalModelEvents, LocalModelStatus, PullProgress } from './types';
import { downloadInstaller, removeInstaller, runInstaller } from './install';
import { pullModel, removeModel, toInstalledModels, waitForModel } from './models';
import { ManagedOllamaServer, probeServer } from './server';

export interface LocalModelManagerOptions {
  /** Used for the managed server's own log file. */
  workspaceRoot: string;
  baseUrl?: string;
  events?: LocalModelEvents;
}

const VERSION_CACHE_MS = 60_000;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'unknown size';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

/**
 * Owns the local model runtime on this machine.
 *
 * Responsibilities, in the order a user meets them:
 *   1. report the truth about what is installed and running;
 *   2. install the runtime on request, showing the real download size;
 *   3. start and stop a server BY AI is allowed to stop;
 *   4. pull and remove models, reporting real progress;
 *   5. never claim a model exists because a file or a flag suggests it.
 *
 * The user's own Ollama is treated as theirs: BY AI can use it, and will not
 * stop or reconfigure it.
 */
export class LocalModelManager {
  private readonly baseUrl: string;
  private readonly logDir: string;
  private server: ManagedOllamaServer | null = null;
  private busy = false;
  private lastError: string | undefined;
  private versionCache = new Map<string, { version?: string; at: number }>();

  constructor(private options: LocalModelManagerOptions) {
    this.baseUrl = options.baseUrl ?? process.env.AI_OLLAMA_URL ?? DEFAULT_OLLAMA_BASE_URL;
    this.logDir = path.join(options.workspaceRoot, 'logs');
  }

  get catalog() {
    return MODEL_CATALOG;
  }

  get defaultModel(): string {
    return process.env.AI_LOCAL_MODEL?.trim() || DEFAULT_MODEL;
  }

  private log(line: string): void {
    this.options.events?.onLog?.(line);
  }

  private async binaryVersion(binary: string): Promise<string | undefined> {
    const cached = this.versionCache.get(binary);
    if (cached && Date.now() - cached.at < VERSION_CACHE_MS) return cached.version;
    const version = await ollamaVersion(binary);
    this.versionCache.set(binary, { version, at: Date.now() });
    return version;
  }

  /** Serializes operations so two pulls cannot fight over the same runtime. */
  private async runExclusive<T>(label: string, work: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error(`BY AI is already busy with another local model task (${label}).`);
    this.busy = true;
    this.lastError = undefined;
    try {
      return await work();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      this.busy = false;
    }
  }

  /** A full, honest snapshot. Safe to call at any time. */
  async status(): Promise<LocalModelStatus> {
    const binary = findOllamaBinary();
    const probe = await probeServer(this.baseUrl);
    const managedByApp = this.server?.running === true;
    const owner = probe.running ? (managedByApp ? 'app' : 'user') : 'none';
    const models = toInstalledModels(probe.models);
    const problems: string[] = [];

    if (!binary && !probe.running) {
      problems.push('Ollama is not installed. BY AI can install it for you (about 1.5 GB, one time).');
    } else if (binary && !probe.running) {
      problems.push('Ollama is installed but not serving yet. Start it to use local AI.');
    } else if (probe.running && models.length === 0) {
      problems.push(`The local model server is running with no model. Pull "${this.defaultModel}" to enable local AI.`);
    }

    const chatModels = models.filter((m) => !m.embeddings);
    const defaultModel = normalizeModelName(this.defaultModel);
    const selected = chatModels.find((m) => m.name.toLowerCase() === defaultModel.toLowerCase()) ?? chatModels[0];

    const status: LocalModelStatus = {
      serverRunning: probe.running,
      managedByApp,
      owner,
      baseUrl: this.baseUrl,
      installed: Boolean(binary),
      models,
      modelCount: models.length,
      detail: probe.running
        ? probe.detail
        : binary
          ? `Ollama is installed at ${binary} but no server is answering on ${this.baseUrl}.`
          : 'No local model runtime is installed on this machine.',
      problems,
      busy: this.busy,
    };
    if (binary) status.binaryPath = binary;
    if (binary) {
      const version = await this.binaryVersion(binary);
      if (version) status.binaryVersion = version;
    }
    if (selected) status.selectedModel = selected.name;
    if (this.lastError) status.lastError = this.lastError;
    this.options.events?.onStatus?.(status);
    return status;
  }

  /**
   * Starts a server BY AI manages, but only when nothing is already serving.
   * Returns the resulting status; never throws for "already running".
   */
  async start(): Promise<LocalModelStatus> {
    return this.runExclusive('start', async () => {
      const before = await probeServer(this.baseUrl);
      if (before.running) {
        this.log('A local model server was already running; leaving it alone.');
        return this.status();
      }
      const binary = findOllamaBinary();
      if (!binary) {
        throw new Error('Ollama is not installed, so there is nothing to start. Install it first.');
      }
      this.server = new ManagedOllamaServer({
        binary,
        baseUrl: this.baseUrl,
        logDir: this.logDir,
        onLog: (line) => this.log(line),
      });
      const probe = await this.server.start();
      this.log(`Started the local model server: ${probe.detail}`);
      return this.status();
    });
  }

  /** Stops only a server BY AI started. A user's own Ollama is left running. */
  async stop(): Promise<LocalModelStatus> {
    return this.runExclusive('stop', async () => {
      if (!this.server) {
        this.log('No BY AI-managed server to stop.');
        return this.status();
      }
      await this.server.stop();
      this.server = null;
      this.log('Stopped the BY AI-managed local model server.');
      return this.status();
    });
  }

  /** Starts the server if it is not already up, without failing the caller. */
  async ensureServer(): Promise<boolean> {
    const probe = await probeServer(this.baseUrl);
    if (probe.running) return true;
    if (!findOllamaBinary()) return false;
    try {
      await this.start();
      return true;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.log(`Could not start the local model server: ${this.lastError}`);
      return false;
    }
  }

  /**
   * Downloads and installs the official runtime, then verifies it exists.
   * The 1.5 GB installer is always deleted afterwards, pass or fail.
   */
  async installRuntime(
    onDownload?: (progress: DownloadProgress) => void
  ): Promise<{ status: LocalModelStatus; removedInstaller: boolean }> {
    return this.runExclusive('install', async () => {
      if (findOllamaBinary()) {
        this.log('Ollama is already installed; skipping the download.');
        return { status: await this.status(), removedInstaller: false };
      }
      if (process.platform !== 'win32') {
        throw new Error('Automatic install is only supported on Windows. Install Ollama manually and re-check.');
      }

      this.log('Downloading the Ollama installer. This is about 1.5 GB and happens once.');
      let filePath: string | undefined;
      let removedInstaller = false;
      try {
        const download = await downloadInstaller({ onProgress: onDownload, onLog: (line) => this.log(line) });
        filePath = download.filePath;
        this.log(`Downloaded ${formatBytes(download.bytes)}. Installing silently...`);
        const code = await runInstaller({ filePath, onLog: (line) => this.log(line) });
        if (code !== 0) {
          throw new Error(`The Ollama installer exited with code ${code}. Windows may have blocked it.`);
        }
        const binary = findOllamaBinary();
        if (!binary) {
          throw new Error(
            'The installer finished but no Ollama executable was found. It may need a restart, or Windows may have blocked it.'
          );
        }
        this.log(`Ollama installed at ${binary}.`);
        return { status: await this.status(), removedInstaller };
      } finally {
        if (filePath) removedInstaller = removeInstaller(filePath);
      }
    });
  }

  /** Pulls a model, starting the server first if that is what it needs. */
  async pull(model: string, onProgress?: (progress: PullProgress) => void): Promise<PullModelResult> {
    return this.runExclusive('pull', async () => {
      const target = normalizeModelName(model);
      if (!target) throw new Error('No model name was given.');
      const binary = findOllamaBinary();
      if (!binary) {
        throw new Error('Ollama is not installed yet, so no model can be downloaded. Install it first.');
      }
      await this.ensureServerUnlocked();

      const emit = (progress: PullProgress): void => {
        (onProgress ?? this.options.events?.onPull)?.(progress);
      };
      const result = await pullModel({ binary, model: target, onProgress: emit, onLog: (line) => this.log(line) });
      const appeared = await waitForModel(() => probeServer(this.baseUrl), target);
      const status = await this.status();
      return { progress: result, appeared, status };
    });
  }

  async remove(model: string): Promise<LocalModelStatus> {
    return this.runExclusive('remove', async () => {
      const binary = findOllamaBinary();
      if (!binary) throw new Error('Ollama is not installed, so there is nothing to remove.');
      await removeModel(binary, model);
      this.log(`Removed model ${normalizeModelName(model)}.`);
      return this.status();
    });
  }

  /** Where model blobs live, so the UI can tell the user what disk space is used. */
  modelsDirInfo(): { dir: string; exists: boolean } {
    const dir = ollamaModelsDir();
    return { dir, exists: fs.existsSync(dir) };
  }

  /** Called by the runtime on shutdown. */
  async dispose(): Promise<void> {
    if (this.server?.running) {
      try {
        await this.server.stop();
      } catch {
        /* shutting down anyway */
      }
    }
    this.server = null;
  }

  /** `start()` without the busy guard, for use inside another exclusive task. */
  private async ensureServerUnlocked(): Promise<void> {
    const probe = await probeServer(this.baseUrl);
    if (probe.running) return;
    if (!findOllamaBinary()) return;
    this.server = new ManagedOllamaServer({
      binary: findOllamaBinary() as string,
      baseUrl: this.baseUrl,
      logDir: this.logDir,
      onLog: (line) => this.log(line),
    });
    await this.server.start();
  }
}

export interface PullModelResult {
  progress: PullProgress;
  /** True when the runtime then listed the model. */
  appeared: boolean;
  status: LocalModelStatus;
}
