import { randomUUID } from 'crypto';
import { StateStore } from './state';
import { RuntimeLogger } from './logging';

export interface SchedulerJob {
  id: string;
  name: string;
  intervalSec: number;
  taskType: 'command' | 'inspect' | 'report';
  command?: string;
  enabled: boolean;
  createdAt: string;
  lastRunAt: string | null;
  lastStatus: 'OK' | 'FAILED' | null;
  runCount: number;
}

export interface SchedulerRunHandlers {
  onRun: (job: SchedulerJob) => Promise<void> | void;
}

/**
 * Interval-based task scheduler. No external cron library: jobs tick on a
 * fixed interval and their schedule is persisted in the runtime state store,
 * so scheduled tasks survive restarts. It reports run failures and the last
 * outcome for each job; it does not fabricate run results.
 */
export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = new Set<string>();
  private tickMs: number;

  constructor(
    private state: StateStore,
    private logger: RuntimeLogger,
    private tickMsArg?: number
  ) {
    this.tickMs = tickMsArg ?? 10_000;
  }

  get jobs(): SchedulerJob[] {
    return this.state.get<SchedulerJob[]>('scheduler.jobs', []);
  }

  list(): SchedulerJob[] {
    return [...this.jobs].sort((a, b) => a.name.localeCompare(b.name));
  }

  get(id: string): SchedulerJob | null {
    return this.jobs.find((j) => j.id === id) ?? null;
  }

  add(input: {
    name: string;
    intervalSec: number;
    taskType: SchedulerJob['taskType'];
    command?: string;
  }): SchedulerJob {
    if (input.intervalSec < 5) {
      throw new SchedulerError('INTERVAL_TOO_SHORT', `INTERVAL_TOO_SHORT: Minimum interval is 5 seconds.`);
    }
    if ((input.taskType === 'command' || input.taskType === 'inspect') && !input.command) {
      throw new SchedulerError('COMMAND_REQUIRED', `COMMAND_REQUIRED: ${input.taskType} jobs require a command.`);
    }
    const job: SchedulerJob = {
      id: randomUUID(),
      name: input.name,
      intervalSec: input.intervalSec,
      taskType: input.taskType,
      command: input.command,
      enabled: true,
      createdAt: new Date().toISOString(),
      lastRunAt: null,
      lastStatus: null,
      runCount: 0,
    };
    this.state.set('scheduler.jobs', [...this.jobs, job]);
    this.logger.runtime('SCHEDULER job added', { name: job.name, intervalSec: job.intervalSec });
    return job;
  }

  update(id: string, patch: Partial<Pick<SchedulerJob, 'enabled' | 'intervalSec' | 'command'>>): SchedulerJob | null {
    const job = this.get(id);
    if (!job) return null;
    const next: SchedulerJob = { ...job, ...patch, id: job.id };
    this.state.set(
      'scheduler.jobs',
      this.jobs.map((j) => (j.id === id ? next : j))
    );
    return next;
  }

  remove(id: string): boolean {
    const jobs = this.jobs;
    const next = jobs.filter((j) => j.id !== id);
    if (next.length === jobs.length) return false;
    this.state.set('scheduler.jobs', next);
    return true;
  }

  /** Start the scheduler loop. Idempotent. */
  start(handlers: SchedulerRunHandlers): void {
    if (this.timer) return;
    this.logger.runtime('SCHEDULER started', { tickMs: this.tickMs, jobs: this.jobs.length });
    this.timer = setInterval(() => this.tick(handlers), this.tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Immediately run a job now (bypassing the tick). */
  async runNow(id: string, handlers: SchedulerRunHandlers | null): Promise<SchedulerJob | null> {
    const job = this.get(id);
    if (!job) return null;
    if (handlers) await this.run(job, handlers);
    return job;
  }

  private async tick(handlers: SchedulerRunHandlers): Promise<void> {
    const now = Date.now();
    for (const job of this.jobs) {
      if (!job.enabled) continue;
      const last = job.lastRunAt ? Date.parse(job.lastRunAt) : 0;
      if (now - last >= job.intervalSec * 1000) {
        await this.run(job, handlers);
      }
    }
  }

  private async run(job: SchedulerJob, handlers: SchedulerRunHandlers): Promise<void> {
    if (this.running.has(job.id)) return;
    this.running.add(job.id);
    const started = new Date().toISOString();
    try {
      await handlers.onRun(job);
      this.mark(job.id, 'OK', started);
    } catch (err) {
      this.logger.warn('runtime', 'SCHEDULER job failed', {
        job: job.name,
        error: err instanceof Error ? err.message : String(err),
      });
      this.mark(job.id, 'FAILED', started);
    } finally {
      this.running.delete(job.id);
    }
  }

  private mark(id: string, status: 'OK' | 'FAILED', at: string): void {
    this.state.set(
      'scheduler.jobs',
      this.jobs.map((j) =>
        j.id === id
          ? { ...j, lastRunAt: at, lastStatus: status, runCount: j.runCount + 1 }
          : j
      )
    );
  }
}

export class SchedulerError extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message);
    this.name = 'SchedulerError';
  }
}