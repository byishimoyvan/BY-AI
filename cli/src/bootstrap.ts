import fs from 'fs';
import path from 'path';
import { BYAIRuntime } from '@by-ai-lab/runtime';

export const PROJECT_ROOT: string =
  process.env.BYAI_PROJECT_ROOT || path.resolve(__dirname, '..', '..');

/** Minimal .env loader (dotenv-lite). Existing env vars win. */
export function loadDotenv(root: string = PROJECT_ROOT): void {
  const file = path.join(root, '.env');
  if (!fs.existsSync(file)) return;
  const raw = fs.readFileSync(file, 'utf-8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (!key) continue;
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

export async function withRuntime<T>(
  fn: (runtime: BYAIRuntime) => Promise<T>,
  options?: { env?: Record<string, string | undefined> }
): Promise<T> {
  loadDotenv();
  const runtime = await BYAIRuntime.create({ env: options?.env ?? process.env });
  try {
    return await fn(runtime);
  } finally {
    await runtime.dispose();
  }
}

export function banner(): string {
  return `BY AI local runtime  v1.0.0  (${process.platform} / node ${process.version})`;
}