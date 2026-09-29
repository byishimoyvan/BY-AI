import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { PROJECT_ROOT } from './bootstrap';

export const BACKGROUND_JOBS_DIR = path.join(PROJECT_ROOT, '.byai', 'jobs');

export type BackgroundStatus = 'RUNNING' | 'COMPLETED' | 'FAILED' | 'NEEDS_INTERACTION';

export interface BackgroundJob {
  id: string;
  goal: string;
  mode: string;
  kind?: string;
  submittedAt: string;
  status: BackgroundStatus;
  taskId?: string;
  response?: string;
  error?: string;
  finishedAt?: string;
}

export function readBackgroundJobs(): BackgroundJob[] {
  try {
    if (!fs.existsSync(BACKGROUND_JOBS_DIR)) return [];
    const jobs: BackgroundJob[] = [];
    for (const f of fs.readdirSync(BACKGROUND_JOBS_DIR)) {
      if (!f.endsWith('.json')) continue;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(BACKGROUND_JOBS_DIR, f), 'utf-8')) as BackgroundJob;
        jobs.push(j);
      } catch {
        // corrupt file — skip, don't crash listing
      }
    }
    return jobs.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
  } catch {
    return [];
  }
}

export function writeBackgroundJob(job: BackgroundJob): void {
  fs.mkdirSync(BACKGROUND_JOBS_DIR, { recursive: true });
  fs.writeFileSync(path.join(BACKGROUND_JOBS_DIR, `${job.id}.json`), JSON.stringify(job, null, 2));
}

export function readBackgroundJob(id: string): BackgroundJob | null {
  try {
    const raw = fs.readFileSync(path.join(BACKGROUND_JOBS_DIR, `${id}.json`), 'utf-8');
    return JSON.parse(raw) as BackgroundJob;
  } catch {
    return null;
  }
}

export async function touchBackgroundJob(id: string, change: Partial<BackgroundJob>): Promise<BackgroundJob | null> {
  const j = readBackgroundJob(id);
  if (!j) return null;
  const next = { ...j, ...change };
  writeBackgroundJob(next);
  return next;
}

/**
 * `byai run --background "<goal>"` schedules the goal and returns immediately.
 * The agent actually runs in a detached child process; its result is written
 * back to the job file so `byai tasks background` can show it. Approval-gated
 * steps cannot be answered in the background, so such jobs finish with
 * NEEDS_INTERACTION and a hint to re-run in the foreground.
 */
export async function submitBackgroundJob(goal: string, mode: string): Promise<BackgroundJob> {
  const job: BackgroundJob = {
    id: randomUUID(),
    goal,
    mode,
    kind: 'run',
    submittedAt: new Date().toISOString(),
    status: 'RUNNING',
  };
  writeBackgroundJob(job);

  const out = fs.openSync(path.join(BACKGROUND_JOBS_DIR, `${job.id}.log`), 'a');
  const entry = path.join(PROJECT_ROOT, 'cli', 'src', 'index.ts');
  const tsx = path.join(PROJECT_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const child = spawn(process.execPath, [tsx, entry, 'ask', goal, '--mode', mode, '--bg-job', job.id], {
    cwd: PROJECT_ROOT,
    detached: true,
    stdio: ['ignore', out, out],
    env: { ...process.env, BYAI_PROJECT_ROOT: PROJECT_ROOT },
  });
  child.unref();
  return job;
}

/**
 * `byai learn <target> --background` — same job-file mechanism as
 * `run --background`, but the child process runs the learn command directly
 * (no agent). The child updates the job status as it works.
 */
export async function submitLearnJob(targetArgs: string[], collection?: string): Promise<BackgroundJob> {
  const job: BackgroundJob = {
    id: randomUUID(),
    goal: `learn ${collection ? `--collection ${collection} ` : ''}${targetArgs.join(' ')}`,
    mode: 'learn',
    kind: 'learn',
    submittedAt: new Date().toISOString(),
    status: 'RUNNING',
  };
  writeBackgroundJob(job);

  const out = fs.openSync(path.join(BACKGROUND_JOBS_DIR, `${job.id}.log`), 'a');
  const entry = path.join(PROJECT_ROOT, 'cli', 'src', 'index.ts');
  const tsx = path.join(PROJECT_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const cmdArgs = ['learn', ...targetArgs];
  if (collection) cmdArgs.push('--collection', collection);
  cmdArgs.push('--bg-job', job.id);
  const child = spawn(process.execPath, [tsx, entry, ...cmdArgs], {
    cwd: PROJECT_ROOT,
    detached: true,
    stdio: ['ignore', out, out],
    env: { ...process.env, BYAI_PROJECT_ROOT: PROJECT_ROOT },
  });
  child.unref();
  return job;
}