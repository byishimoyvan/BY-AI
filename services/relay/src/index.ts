import fs from 'fs';
import path from 'path';
import {
  createPushProvider,
  PairingManager,
} from '@by-ai-lab/companion';
import type { VapidKeys } from '@by-ai-lab/companion';
import { RelayCore } from './core';
import { RelayServer } from './server';

const VAPID_KEY = 'relay.vapid';

/**
 * BY AI relay — standalone process (spec 29, 116, 117).
 *
 * Routes authenticated messages between the paired phone and the desktop.
 * Both sides connect OUTBOUND to this relay, so neither the user's PC nor
 * the phone needs a public IP or port forwarding.
 *
 * Configuration (env):
 *   BYAI_RELAY_PORT       default 8787 — NEVER 3000 (BY HOMIE's port)
 *   BYAI_RELAY_STATE      state file (devices, notifications, commands)
 *   BYAI_RELAY_BASE_URL   public base URL for pairing QR codes
 *   BYAI_RELAY_ENV        DEVELOPMENT (default) or PRODUCTION
 *   BYAI_PUSH_PROVIDER    push provider kind (none => honest Noop)
 *
 * SECURITY: development mode serves plain HTTP on the LAN. Production must
 * terminate TLS in front of this process (reverse proxy) — the relay never
 * invents its own cryptography.
 */

interface RelayArgs {
  port: number;
  stateFile: string;
  baseUrl?: string;
  environment: 'DEVELOPMENT' | 'PRODUCTION';
}

function parseArgs(argv: string[]): RelayArgs {
  const args: RelayArgs = {
    port: Number(process.env.BYAI_RELAY_PORT ?? 8787),
    stateFile: process.env.BYAI_RELAY_STATE ?? path.join(process.cwd(), 'workspace', 'temp', 'relay-state.json'),
    environment: (process.env.BYAI_RELAY_ENV as 'DEVELOPMENT' | 'PRODUCTION') ?? 'DEVELOPMENT',
  };
  if (process.env.BYAI_RELAY_BASE_URL) args.baseUrl = process.env.BYAI_RELAY_BASE_URL;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' && argv[i + 1]) args.port = Number(argv[++i]);
    if (argv[i] === '--state' && argv[i + 1]) args.stateFile = argv[++i];
    if (argv[i] === '--base-url' && argv[i + 1]) args.baseUrl = argv[++i];
    if (argv[i] === '--env' && argv[i + 1]) args.environment = argv[++i] as 'DEVELOPMENT' | 'PRODUCTION';
  }
  if (args.port === 3000) {
    throw new Error('BY AI relay refuses port 3000: it belongs to BY HOMIE. Use BYAI_RELAY_PORT.');
  }
  return args;
}

function log(line: string): void {
  process.stdout.write(`[relay ${new Date().toISOString()}] ${line}\n`);
}

/** Minimal JSON-file store shared by the relay core and the pairing manager. */
class FileStore {
  constructor(private file: string) {}
  private read(): Record<string, unknown> {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8')) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  get(key: string): unknown {
    return this.read()[key];
  }
  set(key: string, value: unknown): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const data = this.read();
      data[key] = value;
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch {
      /* persistence must never crash the relay */
    }
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const store = new FileStore(args.stateFile);
  const core = new RelayCore({ store, environment: args.environment });
  const pairing = new PairingManager(store);
  // The relay owns push, so a VAPID key pair lives here and is kept in the state
  // file: regenerating it on every restart would break every existing
  // subscription. The phone only ever receives the public half. Web Push needs
  // no vendor account, so the relay turns it on by default; BYAI_PUSH_PROVIDER
  // can still force "none".
  const push = createPushProvider(
    { ...process.env, BYAI_PUSH_PROVIDER: process.env.BYAI_PUSH_PROVIDER || 'webpush' },
    {
      loadVapid: () => store.get(VAPID_KEY) as VapidKeys | undefined,
      saveVapid: (keys) => store.set(VAPID_KEY, keys),
    },
  );
  const pushStatus = await push.getStatus();
  log(`Push provider "${push.name}": ${pushStatus.detail}`);

  const server = new RelayServer({
    core,
    pairing,
    push,
    port: args.port,
    publicBaseUrl: args.baseUrl,
    log,
    onSecurityEvent: (event) => log(`SECURITY ${event.type}: ${event.detail}`),
  });

  await server.listen();
  log(`BY AI relay ${args.environment} listening on port ${args.port} (BY HOMIE's 3000 untouched).`);
  log(`Pairing codes created by the desktop are claimed at POST /api/v1/pair/claim.`);
  log(`Companion app: ${args.baseUrl ?? `http://127.0.0.1:${args.port}`}/`);

  const shutdown = (code: number): void => {
    log(`relay exiting (code ${code}).`);
    server.close();
    process.exit(code);
  };
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
}

void main().catch((err) => {
  log(`FATAL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
