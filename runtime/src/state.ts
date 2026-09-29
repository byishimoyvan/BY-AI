import fs from 'fs';
import path from 'path';

/**
 * Simple JSON file-backed state store for the local runtime.
 *
 * Persists sessions, tasks, devices, scheduler jobs and pending approvals so
 * the CLI/runtime can recover state across restarts even without a database.
 * All values are redacted by callers before write; the store only persists
 * what it is given.
 */
export class StateStore {
  private data: Record<string, unknown> = {};

  constructor(private file: string) {
    this.load();
  }

  get filePath(): string {
    return this.file;
  }

  private load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') this.data = parsed;
    } catch {
      this.data = {};
    }
  }

  get<T>(key: string, fallback: T): T {
    const value = this.data[key];
    return value === undefined ? fallback : (value as T);
  }

  set(key: string, value: unknown): void {
    this.data[key] = value;
    this.persist();
  }

  update(key: string, fn: (current: any) => unknown): void {
    this.set(key, fn(this.data[key]));
  }

  persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf-8');
    } catch {
      // state persistence should never crash the runtime
    }
  }

  clear(): void {
    this.data = {};
    this.persist();
  }
}