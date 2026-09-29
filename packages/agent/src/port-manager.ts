import { createServer, Server } from 'net';

export interface PortAllocation {
  id: string;
  service: string;
  projectId: string | null;
  port: number;
  host: string;
  processId: number | null;
  status: 'ALLOCATED' | 'RELEASED';
  createdAt: string;
  releasedAt: string | null;
}

export interface PortStatus {
  port: number;
  free: boolean;
  occupying: { processId: number | null; pid: number | null } | null;
  ownedByByAI: boolean;
}

export interface BookPortInput {
  service: string;
  projectId?: string | null;
  host?: string;
  prefer?: number;
  range?: [number, number];
  processId?: number | null;
}

export class PortManager {
  private allocations = new Map<number, PortAllocation>();
  private busyUntilRelease = new Set<number>();

  constructor(
    private readonly defaultRange: [number, number] = [3010, 3099],
    private readonly probe: (port: number, host: string) => Promise<boolean> = defaultPortProbe,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  async isFree(port: number, host = '127.0.0.1'): Promise<boolean> {
    if (this.busyUntilRelease.has(port)) return false;
    const own = this.allocations.get(port);
    if (own && own.status === 'ALLOCATED') return false;
    return this.probe(port, host);
  }

  async book(input: BookPortInput): Promise<PortAllocation> {
    const host = input.host ?? '127.0.0.1';
    const range = input.range ?? this.defaultRange;
    let port = input.prefer ?? -1 ? input.prefer! : range[0];

    if (input.prefer !== undefined) {
      if (await this.isFree(input.prefer, host)) port = input.prefer;
      else throw new Error(`PORT_IN_USE:${input.prefer}`);
      return this.commit(port, host, input);
    }

    for (let p = range[0]; p <= range[1]; p++) {
      if (await this.isFree(p, host)) return this.commit(p, host, input);
    }
    throw new Error(`NO_FREE_PORT_IN_RANGE:${range[0]}-${range[1]}`);
  }

  private commit(port: number, host: string, input: BookPortInput): PortAllocation {
    if (this.busyUntilRelease.has(port)) throw new Error(`PORT_IN_USE:${port}`);
    const alloc: PortAllocation = {
      id: `alloc_${port}_${Date.now().toString(36)}`,
      service: input.service,
      projectId: input.projectId ?? null,
      port,
      host,
      processId: input.processId ?? null,
      status: 'ALLOCATED',
      createdAt: this.now(),
      releasedAt: null,
    };
    if (input.processId) this.busyUntilRelease.add(port);
    this.allocations.set(port, alloc);
    return alloc;
  }

  async release(port: number): Promise<PortAllocation | null> {
    const alloc = this.allocations.get(port);
    if (!alloc) return null;
    const released: PortAllocation = { ...alloc, status: 'RELEASED', releasedAt: this.now() };
    this.allocations.set(port, released);
    this.busyUntilRelease.delete(port);
    return released;
  }

  list(): PortAllocation[] {
    return Array.from(this.allocations.values()).filter((a) => a.status === 'ALLOCATED');
  }

  ownedAllocations(): PortAllocation[] {
    return this.list().filter((a) => a.processId !== null);
  }
}

export function defaultPortProbe(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const server: Server = createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => server.close(() => resolve(true)));
    server.listen(port, host);
  });
}
