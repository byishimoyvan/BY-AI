import { BYAIRuntime } from '@by-ai-lab/runtime';
import { renderTable } from '../ui';
import { CliUsageError, ParsedArgs, flagString, flagBool, requirePositional } from '../args';

export async function scheduleCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0] ?? 'list';

  if (action === 'list') {
    const jobs = runtime.scheduler.list();
    if (jobs.length === 0) {
      console.log('No scheduled jobs. Add one with: byai schedule add --name <name> --interval <sec> [--command <cmd>]');
      return;
    }
    const rows = jobs.map((j) => [
      j.id.slice(0, 8),
      j.name,
      `${j.intervalSec}s`,
      j.taskType,
      j.enabled ? 'yes' : 'no',
      String(j.runCount),
      j.lastStatus ?? '-',
      j.lastRunAt ? new Date(j.lastRunAt).toISOString() : '-',
    ]);
    console.log(renderTable(['id', 'name', 'interval', 'task', 'enabled', 'runs', 'last', 'lastRunAt'], rows));
    return;
  }

  if (action === 'add') {
    const name = flagString(args, 'name');
    const interval = Number(flagString(args, 'interval'));
    const taskType = (flagString(args, 'task') ?? 'command') as 'command' | 'inspect' | 'report';
    const command = flagString(args, 'command');
    if (!name) throw new CliUsageError('schedule add requires --name');
    if (!interval || !Number.isFinite(interval) || interval < 5) {
      throw new CliUsageError('schedule add requires --interval <seconds> (>= 5)');
    }
    const job = runtime.scheduler.add({ name, intervalSec: Math.floor(interval), taskType, command });
    console.log(`Scheduled job created: ${job.id}`);
    console.log(`  ${job.name} every ${job.intervalSec}s (${job.taskType})`);
    return;
  }

  if (action === 'enable' || action === 'disable') {
    const id = requirePositional(args, 1, 'job id');
    const job = runtime.scheduler.update(id, { enabled: action === 'enable' });
    if (!job) {
      console.error(`Job ${id} not found.`);
      process.exitCode = 1;
      return;
    }
    console.log(`Job ${id} ${action === 'enable' ? 'enabled' : 'disabled'}.`);
    return;
  }

  if (action === 'remove') {
    const id = requirePositional(args, 1, 'job id');
    const removed = runtime.scheduler.remove(id);
    console.log(removed ? `Job ${id} removed.` : `Job ${id} not found.`);
    if (!removed) process.exitCode = 1;
    return;
  }

  if (action === 'run') {
    const id = requirePositional(args, 1, 'job id');
    const job = runtime.scheduler.get(id);
    if (!job) {
      console.error(`Job ${id} not found.`);
      process.exitCode = 1;
      return;
    }
    console.log(`Running job ${job.name} now...`);
    await runtime.scheduler.runNow(id, {
      onRun: async (j) => {
        if ((j.taskType === 'command' || j.taskType === 'inspect') && j.command) {
          const approve = flagBool(args, 'approve');
          const result = await runtime.terminal.execute(
            { command: j.command, cwd: runtime.config.workspaceRoot, reason: `manual run of job ${j.name}` },
            async () => (approve ? 'APPROVED' : 'REJECTED')
          );
          process.stdout.write(result.stdout);
          process.stderr.write(result.stderr);
        }
        void j;
      },
    });
    console.log('Done.');
    return;
  }

  throw new CliUsageError(`Unknown schedule action '${action}'. Use list | add | enable | disable | remove | run.`);
}