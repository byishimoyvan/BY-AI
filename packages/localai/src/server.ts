import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { spawnOptionsFor } from './binary';
import { DEFAULT_OLLAMA_BASE_URL } from './defaults';

/** One model exactly as the runtime described it. Nothing is invented here. */
export interface RuntimeModel {
  name: string;
  sizeBytes?: number;
  parameterSize?: string;
  quantization?: string;
  family?: string;
  modifiedAt?: string;
}

export interface ServerProbe {
  running: boolean;
  baseUrl: string;
  version?: string;
  models: RuntimeModel[];
  /** Why the server is not usable, in plain language. */
  detail: string;
}

function parseModels(payload: unknown): RuntimeModel[] {
  const list = (payload as { models?: unknown })?.models;
  if (!Array.isArray(list)) return [];
  const out: RuntimeModel[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    const name = typeof row.name === 'string' ? row.name : typeof row.model === 'string' ? row.model : '';
    if (!name) continue;
    const details = (row.details ?? {}) as Record<string, unknown>;
    const model: RuntimeModel = { name };
    if (typeof row.size === 'number') model.sizeBytes = row.size;
    if (typeof details.parameter_size === 'string') model.parameterSize = details.parameter_size;
    if (typeof details.quantization_level === 'string') model.quantization = details.quantization_level;
    if (typeof details.family === 'string') model.family = details.family;
    if (typeof row.modified_at === 'string') model.modifiedAt = row.modified_at;
    out.push(model);
  }
  return out;
}

function unavailable(baseUrl: string, detail: string): ServerProbe {
  return { running: false, baseUrl, models: [], detail };
}

/**
 * Asks a real Ollama-compatible server what it has.
 *
 * This is the only source of truth for "is there a local model". If nothing
 * answers, the result is `running: false` with a reason - never an optimistic
 * guess, because a wrong "local model ready" is exactly the kind of lie that
 * makes an assistant untrustworthy.
 */
export function probeServer(
  baseUrl: string = process.env.AI_OLLAMA_URL ?? DEFAULT_OLLAMA_BASE_URL,
  timeoutMs = 2_500
): Promise<ServerProbe> {
  return new Promise((resolve) => {
    let url: URL;
    try {
      url = new URL('/api/tags', baseUrl);
    } catch {
      resolve(unavailable(baseUrl, `AI_OLLAMA_URL is not a valid URL: ${baseUrl}`));
      return;
    }

    const req = http.get(
      { hostname: url.hostname, port: url.port, path: url.pathname, timeout: timeoutMs },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            resolve(unavailable(baseUrl, `The local model server answered HTTP ${res.statusCode} on ${baseUrl}.`));
            return;
          }
          try {
            const payload = JSON.parse(raw) as { version?: unknown };
            const models = parseModels(payload);
            resolve({
              running: true,
              baseUrl,
              version: typeof payload.version === 'string' ? payload.version : undefined,
              models,
              detail: models.length
                ? `Local model server ready with ${models.length} model(s): ${models.map((m) => m.name).join(', ')}`
                : 'The local model server is running but has NO model. Pull one to enable local AI.',
            });
          } catch {
            resolve(unavailable(baseUrl, 'The local model server returned a response BY AI could not read.'));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve(unavailable(baseUrl, `No local model server answered at ${baseUrl}.`));
    });
    req.on('error', (err: NodeJS.ErrnoException) => {
      resolve(unavailable(baseUrl, `No local model server reachable at ${baseUrl} (${err.code ?? err.message}).`));
    });
  });
}

export interface StartOptions {
  binary: string;
  baseUrl?: string;
  /** Where to write the server's own output for troubleshooting. */
  logDir?: string;
  /** How long to wait for /api/tags to answer after spawning. */
  readyTimeoutMs?: number;
  onLog?: (line: string) => void;
}

/**
 * A local model server that BY AI started, and therefore may stop.
 *
 * The user's own Ollama (tray app or service) is never touched: the caller only
 * reaches this class after a probe proved nothing is listening, and `stop()`
 * refuses to act on a process we did not spawn.
 */
export class ManagedOllamaServer {
  private child: ChildProcess | null = null;
  private logStream: fs.WriteStream | null = null;

  constructor(private options: StartOptions) {}

  get running(): boolean {
    return this.child !== null && this.child.exitCode === null && !this.child.killed;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  /** Host:port Ollama should bind, derived from the base URL. */
  private hostPort(): string {
    const url = new URL(this.options.baseUrl ?? DEFAULT_OLLAMA_BASE_URL);
    return `${url.hostname}:${url.port || 11434}`;
  }

  /**
   * Starts `ollama serve` and waits until it really answers.
   * Resolves only on a successful probe; rejects with the server's own output.
   */
  async start(): Promise<ServerProbe> {
    if (this.running) {
      const probe = await probeServer(this.options.baseUrl);
      if (probe.running) return probe;
    }

    const env: NodeJS.ProcessEnv = { ...process.env, OLLAMA_HOST: this.hostPort() };
    // Keep the user's own model cache; never relocate their blobs.
    if (process.env.OLLAMA_MODELS) env.OLLAMA_MODELS = process.env.OLLAMA_MODELS;

    this.child = spawn(this.options.binary, ['serve'], {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...spawnOptionsFor(this.options.binary),
    });

    if (this.options.logDir) {
      try {
        fs.mkdirSync(this.options.logDir, { recursive: true });
        this.logStream = fs.createWriteStream(path.join(this.options.logDir, 'ollama-serve.log'), { flags: 'a' });
      } catch {
        this.logStream = null;
      }
    }

    const relay = (chunk: Buffer | string): void => {
      const text = chunk.toString();
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        this.logStream?.write(`${line}\n`);
        this.options.onLog?.(line);
      }
    };
    this.child.stdout?.on('data', relay);
    this.child.stderr?.on('data', relay);

    const exited = new Promise<never>((_resolve, reject) => {
      this.child?.once('exit', (code, signal) => {
        reject(new Error(`The local model server stopped immediately (code ${code ?? 'none'}, signal ${signal ?? 'none'}).`));
      });
      this.child?.once('error', (err) => {
        reject(new Error(`Could not start the local model server: ${err.message}`));
      });
    });

    const readyTimeoutMs = this.options.readyTimeoutMs ?? 30_000;
    const deadline = Date.now() + readyTimeoutMs;
    // Poll: a freshly spawned ollama needs a moment before it binds the port.
    while (Date.now() < deadline) {
      const probe = await probeServer(this.options.baseUrl, 1_500);
      if (probe.running) return probe;
      await Promise.race([exited, delay(500)]);
    }

    try {
      await this.stop();
    } catch {
      /* it refused to die; the timeout below is the real error to report */
    }
    throw new Error(`The local model server did not answer within ${Math.round(readyTimeoutMs / 1000)}s.`);
  }

  /**
   * Kills the whole process tree.
   *
   * `child.kill()` alone is not enough on Windows: when the runtime is reached
   * through a .cmd shim (or spawns helpers of its own), killing the direct child
   * leaves the real server running and still holding the port. Reporting
   * "stopped" in that case would be a lie, so we terminate the tree with
   * taskkill /T and then verify the port is actually free.
   */
  private async killTree(child: ChildProcess): Promise<void> {
    if (process.platform === 'win32' && child.pid) {
      await new Promise<void>((resolve) => {
        const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        killer.on('exit', () => resolve());
        killer.on('error', () => resolve());
      });
      return;
    }
    try {
      child.kill();
    } catch {
      /* already gone */
    }
  }

  /**
   * Stops ONLY a server this class started. A user's own Ollama is left alone.
   * Resolves once the port has actually stopped answering.
   */
  async stop(): Promise<void> {
    const child = this.child;
    this.child = null;
    this.logStream?.end();
    this.logStream = null;
    if (!child || child.exitCode !== null) return;

    await this.killTree(child);

    // Confirm the truth rather than assuming the kill worked.
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      const probe = await probeServer(this.options.baseUrl, 1_000);
      if (!probe.running) return;
      await delay(300);
    }
    throw new Error(
      'BY AI asked the local model server to stop, but something is still answering on this port. It may have been started outside BY AI.'
    );
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
