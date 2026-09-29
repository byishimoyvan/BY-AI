import fs from 'fs';
import net from 'net';
import path from 'path';
import { RunService, isWakeServiceRunning, writeServiceState, WAKE_IPC_PIPE } from '@by-ai-lab/voice';

/**
 * BY AI wake service — the always-available background wake listener.
 *
 * Runs as its own lightweight process, independent of the desktop window and
 * the CLI. Responsibilities (and nothing more):
 *   - listen for the wake event (double clap) through the REAL microphone;
 *   - on wake, activate BY AI (see launchByAi) and log the event;
 *   - answer a tiny loopback-only status/stop IPC so doctor and the tray can
 *     inspect it without exposing anything to the network.
 *
 * It NEVER requires the AI model: wake works with Ollama offline.
 */

interface ServiceArgs {
  stateDir: string;
  /** Launch the desktop app on wake (default true). */
  launch?: boolean;
}

function parseArgs(argv: string[]): ServiceArgs {
  const args: ServiceArgs = { stateDir: process.env.BYAI_STATE_DIR ?? path.join(process.cwd(), 'workspace', 'temp') };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--state-dir' && argv[i + 1]) args.stateDir = argv[++i];
    if (argv[i] === '--no-launch') args.launch = false;
  }
  return args;
}

function log(line: string): void {
  const stamp = new Date().toISOString();
  process.stdout.write(`[wake-service ${stamp}] ${line}\n`);
  try {
    fs.mkdirSync(path.join(serviceArgs.stateDir, '..', 'logs'), { recursive: true });
    fs.appendFileSync(path.join(serviceArgs.stateDir, '..', 'logs', 'wake-service.log'), `${stamp} ${line}\n`);
  } catch {
    /* logging must never crash the service */
  }
}

const serviceArgs = parseArgs(process.argv.slice(2));
let stopping = false;

/** Activates BY AI after a wake. Detached so a slow launch never blocks listening. */
function launchByAi(reason: string): void {
  if (serviceArgs.launch === false) return;
  const { spawn } = require('child_process') as typeof import('child_process');
  log(`wake -> activating BY AI (${reason})`);
  try {
    const projectRoot = process.env.BYAI_PROJECT_ROOT ?? path.resolve(__dirname, '..', '..', '..');
    const electron = path.join(projectRoot, 'node_modules', 'electron', 'dist', 'electron.exe');
    const desktopDir = path.join(projectRoot, 'apps', 'desktop');
    if (fs.existsSync(electron)) {
      const child = spawn(electron, [desktopDir], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        env: { ...process.env, BYAI_PROJECT_ROOT: projectRoot, BYAI_WAKE_ACTIVATED: reason },
      });
      child.unref();
      log(`BY AI desktop launched (pid ${child.pid}).`);
      return;
    }
    log('Electron binary not found; BY AI window not launched (wake still logged).');
  } catch (err) {
    log(`Could not launch BY AI: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function main(): Promise<void> {
  if (isWakeServiceRunning()) {
    log('A wake service instance is already running. Exiting (single instance).');
    process.exit(0);
  }

  const stateDir = serviceArgs.stateDir;
  const service = new RunService(
    {
      stateDir,
      wakeMode: 'CLAP_WAKE',
      onWake: (info) => {
        log(`WAKE at ${info.at}`);
        launchByAi(`double clap at ${info.at}`);
      },
    },
    log
  );

  // Loopback-only IPC: status + stop. Nothing is exposed to the network.
  const ipc = net.createServer((socket) => {
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString();
      if (!buf.includes('\n')) return;
      const cmd = buf.trim().split('\n')[0];
      buf = '';
      if (cmd === 'status') {
        socket.end(JSON.stringify({ ok: true, state: service.status }) + '\n');
      } else if (cmd === 'stop') {
        socket.end(JSON.stringify({ ok: true, stopping: true }) + '\n');
        setTimeout(() => void shutdown(0), 100);
      } else {
        socket.end(JSON.stringify({ ok: false, error: 'unknown command' }) + '\n');
      }
    });
    socket.on('error', () => undefined);
  });
  try {
    ipc.listen(`\\\\.\\pipe\\${WAKE_IPC_PIPE}`);
  } catch (err) {
    log(`IPC pipe unavailable (${err instanceof Error ? err.message : String(err)}); continuing without IPC.`);
  }

  const started = await service.start();
  if (!started.ok) {
    log(`FATAL: ${started.detail}`);
    process.exitCode = 3;
    return;
  }

  writeServiceState(stateDir, service.status);
  const heartbeat = setInterval(() => {
    if (!stopping) writeServiceState(stateDir, service.status);
  }, 5_000);

  const shutdown = (code: number): void => {
    if (stopping) return;
    stopping = true;
    clearInterval(heartbeat);
    service.stop();
    try {
      ipc.close();
    } catch {
      /* closing anyway */
    }
    try {
      fs.rmSync(path.join(stateDir, 'wake-service.json'), { force: true });
    } catch {
      /* nothing to clean */
    }
    log(`wake service exiting (code ${code}).`);
    process.exit(code);
  };

  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  process.on('exit', () => {
    if (!stopping) service.stop();
  });

  log('BY AI wake service is ACTIVE. Clap twice to wake BY AI.');
}

void main();
