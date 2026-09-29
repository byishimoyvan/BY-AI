import { PrismaClient } from '@by-ai-lab/database';

export type DatabaseStatus = 'CONNECTED' | 'DOWN' | 'NOT_CONFIGURED';

const CONNECT_TIMEOUT_MS = 3000;

/**
 * Manages the database connection for the local runtime. The runtime must
 * operate without the database: any failure marks it DOWN and services fall
 * back to local (in-memory / file) implementations.
 */
export class DatabaseManager {
  private _client: PrismaClient | null = null;
  private _status: DatabaseStatus = 'NOT_CONFIGURED';

  constructor(private url: string | undefined) {}

  get status(): DatabaseStatus {
    return this._status;
  }

  get client(): PrismaClient | null {
    return this._client;
  }

  get online(): boolean {
    return this._status === 'CONNECTED';
  }

  async connect(): Promise<DatabaseStatus> {
    if (!this.url) {
      this._status = 'NOT_CONFIGURED';
      this._client = null;
      return this._status;
    }

    try {
      const client = new PrismaClient();
      await withTimeout(client.$queryRaw`SELECT 1`, CONNECT_TIMEOUT_MS);
      this._client = client;
      this._status = 'CONNECTED';
    } catch {
      this._client = null;
      this._status = 'DOWN';
    }
    return this._status;
  }

  async disconnect(): Promise<void> {
    try {
      await this._client?.$disconnect();
    } catch {
      // ignore
    }
    this._client = null;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('DB_CONNECT_TIMEOUT')), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

export function describeStatus(status: DatabaseStatus): string {
  return status === 'CONNECTED' ? 'ONLINE' : status === 'DOWN' ? 'OFFLINE' : 'NOT CONFIGURED';
}