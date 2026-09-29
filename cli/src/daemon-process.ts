import fs from 'fs';
import { BYAIRuntime } from '@by-ai-lab/runtime';
import { loadDotenv, PROJECT_ROOT } from './bootstrap';
import { daemonFile } from './daemon';

const DAEMON_STATE_KEY = 'daemon';

/**
 * Long-running daemon process started by `byai start`. Boots the local
 * runtime, recovers interrupted tasks, runs the scheduler (scheduled commands
 * go through the controlled terminal with the configured approval policy),
 * and records its pid so `byai stop` can shut it down cleanly.
 */
async function main(): Promise<void> {
  loadDotenv(PROJECT_ROOT);
  const runtime = await BYAIRuntime.create();

  const interrupted = runtime.recoverTasks();
  runtime.logger.runtime('DAEMON boot', {
    pid: process.pid,
    interruptedTasks: interrupted.length,
    workspaceRoot: runtime.config.workspaceRoot,
  });

  if (runtime.database.online) {
    const connected = await runtime.connectAgent().catch((err) => ({
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
    }));
    if (!connected.ok) {
      runtime.logger.warn('runtime', 'DAEMON agent not connected', { reason: connected.reason });
    }
  }

  runtime.state.set(DAEMON_STATE_KEY, {
    pid: process.pid,
    startedAt: new Date().toISOString(),
  });
  fs.writeFileSync(
    daemonFile(),
    JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }, null, 2),
    'utf-8'
  );

  const autoApprove = process.env.BYAI_SCHEDULER_AUTO_APPROVE === 'true';
  runtime.scheduler.start({
    onRun: async (job) => {
      if ((job.taskType === 'command' || job.taskType === 'inspect') && job.command) {
        await runtime.terminal.execute(
          {
            command: job.command,
            cwd: runtime.config.workspaceRoot,
            reason: `Scheduled job '${job.name}'`,
            timeoutMs: runtime.config.terminalTimeoutMs,
          },
          async () => (autoApprove ? 'APPROVED' : 'REJECTED')
        );
      }
      if (job.taskType === 'report') {
        const status = await runtime.status();
        runtime.logger.runtime('SCHEDULED REPORT', { job: job.name, state: status.generatedAt });
      }
    },
  });

  runtime.logger.runtime('DAEMON ready', { pid: process.pid, schedulerJobs: runtime.scheduler.list().length });

  const shutdown = async (signal: string) => {
    runtime.logger.runtime('DAEMON shutdown', { pid: process.pid, signal });
    runtime.scheduler.stop();
    clearInterval(keepAlive);
    try {
      runtime.state.update(DAEMON_STATE_KEY, () => null);
      fs.unlinkSync(daemonFile());
    } catch {
      /* ignore */
    }
    await runtime.dispose();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGBREAK', () => void shutdown('SIGBREAK'));

  // Keep the event loop alive (must stay referenced so the daemon does not exit).
  const keepAlive = setInterval(() => {}, 1 << 24);
}

main().catch((err) => {
  console.error('[byai daemon] fatal:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});