import { execFile, spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { spawnOptionsFor } from './binary';

/**
 * A stand-in for the real `ollama` executable.
 *
 * Tests point OLLAMA_BINARY at this so the manager's REAL spawn, progress
 * parsing, probing and shutdown paths run against something deterministic.
 * No network and no real Ollama install is required.
 */

export interface StubOptions {
  /** Models the fake server should report, as runtime-shaped objects. */
  models?: Array<Record<string, unknown>>;
  /** Version string for --version. */
  version?: string;
  /** Exit code for `pull` (non-zero simulates a failure). */
  pullExit?: number;
  /** Text `pull` prints before exiting. */
  pullOutput?: string;
  /** Fail `serve` immediately with this message. */
  serveFail?: string;
  /** Seconds to wait before the fake server binds its port. */
  serveDelayMs?: number;
}

const DEFAULT_PULL_OUTPUT = [
  'pulling manifest',
  'pulling 8eabdc4ca7fd',
  'downloading a1b2c3  12%',
  'downloading a1b2c3  100%',
  'verifying sha256 digest',
  'writing manifest',
  'success',
].join('\r\n');

export function writeStub(dir: string, options: StubOptions = {}): string {
  fs.mkdirSync(dir, { recursive: true });
  const configPath = path.join(dir, 'stub-config.json');
  fs.writeFileSync(configPath, JSON.stringify({ models: [], ...options }, null, 2));

  const script = `
// Fake ollama CLI. Reads stub-config.json next to this file.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(fs.readFileSync(path.join(here, 'stub-config.json'), 'utf8'));
const args = process.argv.slice(2);
const log = (m) => process.stdout.write(m + '\\n');

if (args[0] === '--version') {
  log('ollama version is ' + (cfg.version || '0.0.0-stub'));
  process.exit(0);
}

if (args[0] === 'list') {
  log('NAME\tID\tSIZE\tMODIFIED');
  for (const m of cfg.models || []) log(m.name + '\\tstub\\t1 GB\\tnow');
  process.exit(0);
}

if (args[0] === 'rm') {
  fs.appendFileSync(path.join(here, 'calls.log'), 'rm ' + args[1] + '\\n');
  log("success");
  process.exit(0);
}

if (args[0] === 'pull') {
  fs.appendFileSync(path.join(here, 'calls.log'), 'pull ' + args[1] + '\\n');
  process.stdout.write(cfg.pullOutput || ${JSON.stringify(DEFAULT_PULL_OUTPUT)});
  if (cfg.pullOutput === 'FAIL') { process.stderr.write('pull failed: manifest not found\\n'); process.exit(1); }
  const code = cfg.pullExit || 0;
  if (code === 0) {
    // Record the model so a later probe can see it.
    const next = JSON.parse(fs.readFileSync(path.join(here, 'stub-config.json'), 'utf8'));
    const name = args[1];
    if (!(next.models || []).some((m) => m.name === name)) {
      next.models = [...(next.models || []), { name, size: 1234567, details: { parameter_size: '0.5B', quantization_level: 'Q4_0', family: 'stub' } }];
      fs.writeFileSync(path.join(here, 'stub-config.json'), JSON.stringify(next, null, 2));
    }
  }
  process.exit(code);
}

if (args[0] === 'serve') {
  if (cfg.serveFail) { process.stderr.write(cfg.serveFail + '\\n'); process.exit(1); }
  const hostPort = process.env.OLLAMA_HOST || '127.0.0.1:11434';
  const [hostname, portStr] = hostPort.split(':');
  const port = Number(portStr);
  const server = http.createServer((req, res) => {
    if ((req.url || '').startsWith('/api/tags')) {
      const cfgNow = JSON.parse(fs.readFileSync(path.join(here, 'stub-config.json'), 'utf8'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: cfgNow.models || [] }));
      return;
    }
    res.writeHead(404).end('{}');
  });
  const bind = () => server.listen(port, hostname, () => log('stub server listening on ' + hostPort));
  if (cfg.serveDelayMs) setTimeout(bind, cfg.serveDelayMs); else bind();
  process.on('SIGTERM', () => { server.close(); process.exit(0); });
  process.on('SIGINT', () => { server.close(); process.exit(0); });
} else {
  log('stub: unsupported command ' + JSON.stringify(args));
  process.exit(2);
}
`;

  const scriptPath = path.join(dir, 'stub.mjs');
  fs.writeFileSync(scriptPath, script, 'utf8');

  // A .cmd wrapper so the file is directly spawnable on Windows.
  const cmdPath = path.join(dir, 'ollama.cmd');
  fs.writeFileSync(cmdPath, `@node "%~dp0stub.mjs" %*\r\n`, 'ascii');
  return cmdPath;
}

export function stubCalls(dir: string): string[] {
  const file = path.join(dir, 'calls.log');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
}

export function updateStub(dir: string, options: StubOptions): void {
  const file = path.join(dir, 'stub-config.json');
  const current = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  fs.writeFileSync(file, JSON.stringify({ ...current, ...options }, null, 2));
}

export function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `byai-${prefix}-`));
}

/** Confirms the stub is actually executable before a test depends on it. */
export function assertStubRuns(binary: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      ['--version'],
      { timeout: 20_000, windowsHide: true, ...spawnOptionsFor(binary) },
      (err, stdout, stderr) => {
        if (err && !stdout && !stderr) {
          reject(new Error(`The stub ollama is not executable: ${err.message}`));
          return;
        }
        resolve(`${stdout}${stderr}`.trim());
      }
    );
  });
}

export function spawnStub(binary: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  return spawn(binary, args, {
    env: { ...process.env, ...env },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...spawnOptionsFor(binary),
  });
}

export function waitForHttp(url: string, timeoutMs = 8000): Promise<boolean> {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const attempt = (): void => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      });
      req.on('error', () => {
        if (Date.now() > deadline) resolve(false);
        else setTimeout(attempt, 150);
      });
      req.setTimeout(1500, () => req.destroy());
    };
    attempt();
  });
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}
