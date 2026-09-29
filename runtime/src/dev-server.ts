import fs from 'fs';
import path from 'path';
import { spawn, ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import { PortManager, PortAllocation } from '@by-ai-lab/agent';
import { ShellExecutor, killTree } from '@by-ai-lab/executor';
import * as net from 'net';
import { RuntimeLogger } from './logging';
import { StateStore } from './state';

export interface DevServerRecord {
  id: string;
  project: string;
  command: string;
  cwd: string;
  pid: number | null;
  port: number | null;
  host: string;
  status: 'STARTING' | 'RUNNING' | 'STOPPED' | 'FAILED';
  startedAt: string;
  stoppedAt: string | null;
  logs: string[];
  allocationId?: string;
}

export interface PortOccupant {
  pid: number | null;
  name: string | null;
  ownedByByAI: boolean;
}

export class PortConflictError extends Error {
  constructor(
    public port: number,
    public occupant: PortOccupant
  ) {
    super(
      `Port ${port} is occupied by process ${occupant.name ?? occupant.pid ?? 'unknown'}. BY AI will not interfere with it.`
    );
    this.name = 'PortConflictError';
  }
}

const LOG_BUFFER = 200;
const BIND_WAIT_MS = 30_000;

/**
 * Development server manager. Only BY AI-OWNED processes (spawned here and
 * tracked with their PID) are managed. If a requested port is in use by
 * another application, BY AI NEVER kills or modifies that process: it reports
 * the occupant and, when allowed, picks another available port.
 */
export class DevServerManager {
  private servers = new Map<string, DevServerRecord>();

  constructor(
    private opts: {
      ports: PortManager;
      executor: ShellExecutor;
      workspaceProjectsRoot: string;
      logger: RuntimeLogger;
      state: StateStore;
    }
  ) {
    this.hydrate();
  }

  private hydrate() {
    const saved = this.opts.state.get<DevServerRecord[]>('dev-servers', []);
    for (const rec of saved) {
      if (rec.status === 'RUNNING' || rec.status === 'STARTING') {
        // process is gone after restart; mark it stopped honestly
        this.servers.set(rec.id, { ...rec, status: 'STOPPED', stoppedAt: new Date().toISOString() });
      } else {
        this.servers.set(rec.id, rec);
      }
    }
  }

  private persist() {
    this.opts.state.set('dev-servers', Array.from(this.servers.values()));
  }

  list(): DevServerRecord[] {
    return Array.from(this.servers.values()).sort((a, b) =>
      b.startedAt.localeCompare(a.startedAt)
    );
  }

  get(id: string): DevServerRecord | null {
    return this.servers.get(id) ?? null;
  }

  async startProject(input: {
    project: string;
    command?: string;
    port?: number;
    host?: string;
    range?: [number, number];
    cwd?: string;
  }): Promise<DevServerRecord> {
    const cwd = path.resolve(input.cwd ?? path.join(this.opts.workspaceProjectsRoot, input.project));
    const host = input.host ?? '127.0.0.1';
    const command = input.command ?? 'npm run dev';

    if (!fs.existsSync(cwd)) {
      throw new Error(`PROJECT_NOT_FOUND: ${input.project}`);
    }

    const portBook = await this.allocatePort(input.port, input.range, host, input.project);

    const record: DevServerRecord = {
      id: randomUUID(),
      project: input.project,
      command,
      cwd,
      pid: null,
      port: portBook.port,
      host,
      status: 'STARTING',
      startedAt: new Date().toISOString(),
      stoppedAt: null,
      logs: [],
      allocationId: portBook.id,
    };
    this.servers.set(record.id, record);

    this.opts.logger.runtime('DEV SERVER starting', {
      project: input.project,
      port: record.port,
      command,
    });

    try {
      const child = this.spawn(command, cwd, record);
      record.pid = child.pid ?? null;
      this.opts.state.update('dev-servers', () => this.list());

      const bound = await this.waitForBind(portBook.port, host, child.pid, BIND_WAIT_MS);
      if (bound) {
        record.status = 'RUNNING';
        this.opts.logger.runtime('DEV SERVER running', {
          project: input.project,
          port: record.port,
          pid: record.pid,
        });
      } else {
        record.status = 'FAILED';
        record.logs.push('[byai] Server did not bind the allocated port in time.');
      }
    } catch (err) {
      record.status = 'FAILED';
      record.logs.push(`[byai] ${err instanceof Error ? err.message : String(err)}`);
      await this.releasePort(record);
    }

    this.persist();
    return record;
  }

  private allocatePort(
    prefer: number | undefined,
    range: [number, number] | undefined,
    host: string,
    project: string
  ): Promise<PortAllocation> {
    if (prefer !== undefined) {
      return this.bookPreferred(prefer, host, project);
    }
    return this.opts.ports.book({ service: 'dev-server', projectId: project, host, range: range ?? [3010, 3099] });
  }

  private async bookPreferred(port: number, host: string, project: string): Promise<PortAllocation> {
    const free = await this.opts.ports.isFree(port, host);
    if (!free) {
      const occupant = await detectPortUsage(port, this.opts.executor);
      throw new PortConflictError(port, {
        ...occupant,
        ownedByByAI: this.opts.ports.ownedAllocations().some((a) => a.port === port),
      });
    }
    return this.opts.ports.book({ service: 'dev-server', projectId: project, host, prefer: port });
  }

  private spawn(command: string, cwd: string, record: DevServerRecord): ChildProcess {
    const [bin, ...args] = splitCommand(command);
    const npmBin = bin === 'npm' ? (process.platform === 'win32' ? 'npm.cmd' : 'npm') : bin;

    const child = spawn(npmBin, args, {
      cwd,
      shell: false,
      windowsHide: true,
      env: {
        ...process.env,
        BYAI_DEV_SERVER: record.id,
      },
    });

    const push = (line: string) => {
      record.logs.push(line);
      if (record.logs.length > LOG_BUFFER) record.logs.splice(0, record.logs.length - LOG_BUFFER);
    };

    child.stdout?.on('data', (d: Buffer) => push(d.toString().trimEnd()));
    child.stderr?.on('data', (d: Buffer) => push(d.toString().trimEnd()));

    child.on('exit', (code) => {
      if (record.status === 'STARTING' || record.status === 'RUNNING') {
        record.status = code === 0 ? 'STOPPED' : 'FAILED';
        record.stoppedAt = new Date().toISOString();
        if (code !== 0) record.logs.push(`[byai] exited with code ${code}`);
      }
      this.releasePort(record);
      this.persist();
    });

    child.on('error', (err) => {
      record.logs.push(`[byai] spawn error: ${err.message}`);
      record.status = 'FAILED';
      this.releasePort(record);
      this.persist();
    });

    return child;
  }

  private async waitForBind(
    port: number,
    host: string,
    expectedPid: number | undefined | null,
    timeoutMs: number
  ): Promise<boolean> {
    const start = Date.now();
    if (expectedPid === null || expectedPid === undefined) {
      return await isPortListening(port, host, timeoutMs);
    }
    while (Date.now() - start < timeoutMs) {
      const usage = await detectPortUsage(port, this.opts.executor);
      if (usage.pid && (usage.pid === expectedPid || processIsDescendant(usage.pid, expectedPid))) {
        return true;
      }
      const listening = await isPortListening(port, host, 400);
      if (listening) return true;
      await sleep(500);
    }
    return false;
  }

  async stop(id: string): Promise<DevServerRecord | null> {
    const record = this.servers.get(id);
    if (!record) return null;
    if (record.pid) {
      killTree(record.pid);
      record.logs.push('[byai] server stopped by BY AI');
    }
    record.status = 'STOPPED';
    record.stoppedAt = new Date().toISOString();
    await this.releasePort(record);
    this.persist();
    return record;
  }

  private async releasePort(record: DevServerRecord) {
    if (record.allocationId) {
      const allocation = this.opts.ports
        .list()
        .find((a) => a.id === record.allocationId);
      if (allocation) {
        await this.opts.ports.release(allocation.port);
      }
      record.allocationId = undefined;
    }
  }

  logs(id: string, limit?: number): string[] {
    const record = this.servers.get(id);
    if (!record) return [];
    const logs = record.logs;
    return limit ? logs.slice(-limit) : logs;
  }
}

/** Detect which process (pid + name) is listening on a port. */
export async function detectPortUsage(
  port: number,
  executor: ShellExecutor
): Promise<{ pid: number | null; name: string | null }> {
  if (executor.kind === 'powershell') {
    try {
      const res = await executor.execute({
        command: `$c = Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue; Write-Output ($c.OwningProcess.ToString() + "|" + $p.ProcessName) }`,
        cwd: process.cwd(),
        timeoutMs: 10_000,
      });
      const line = res.stdout.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] ?? '';
      const [pid, name] = line.split('|');
      if (pid && Number(pid) > 0) return { pid: Number(pid), name: name || null };
      return { pid: null, name: null };
    } catch {
      return { pid: null, name: null };
    }
  }

  try {
    const res = await executor.execute({
      command: `netstat -ano -p tcp | findstr "LISTENING" | findstr ":${port} "`,
      cwd: process.cwd(),
      timeoutMs: 10_000,
    });
    const tokens = res.stdout.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0]?.split(/\s+/);
    const pid = tokens && tokens.length ? Number(tokens[tokens.length - 1]) : null;
    if (!pid) return { pid: null, name: null };
    const task = await executor.execute({
      command: `tasklist /FI "PID eq ${pid}" /FO CSV /NH`,
      cwd: process.cwd(),
      timeoutMs: 10_000,
    });
    const name = task.stdout.split(',')[0]?.replace(/"/g, '') || null;
    return { pid, name };
  } catch {
    return { pid: null, name: null };
  }
}

export function isPortListening(port: number, host = '127.0.0.1', timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(false);
    });
    socket.connect(port, host);
  });
}

function processIsDescendant(childPid: number, parentPid: number): boolean {
  // Windows: wmic childof check is slow/undocumented; keep it simple: a match
  // on the port occupant PID is accepted during the bind window.
  void childPid;
  void parentPid;
  return false;
}

function splitCommand(command: string): string[] {
  const parts = command.trim().split(/\s+/);
  const bin = parts[0] ?? '';
  const args = parts.slice(1);
  return [bin, ...args];
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}