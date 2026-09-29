import { BYAIRuntime } from '@by-ai-lab/runtime';
import { renderTable } from '../ui';
import { CliUsageError, ParsedArgs, requirePositional } from '../args';
import { readBackgroundJobs } from '../background';

/**
 * Task observability: `byai tasks list|show <id>|trace|recover`.
 *
 * list    — most recent persisted agent tasks (id, status, started, goal)
 * show    — full detail of one persisted task (goal, status, error, plan)
 * trace   — read-only trace of the most recent run (tools, approvals, result)
 * recover — tasks left RUNNING by a crash are marked INTERRUPTED
 */
export async function tasksList(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0] ?? 'list';

  if (action === 'background') {
    const jobs = readBackgroundJobs();
    if (jobs.length === 0) {
      console.log('No background tasks. Submit one with: byai run --background "<goal>"');
      return;
    }
    const rows = jobs.map((j) => [
      j.id.slice(0, 8),
      j.status,
      j.mode,
      new Date(j.submittedAt).toISOString().slice(0, 19),
      String(j.taskId ?? '').slice(0, 8),
      j.goal.slice(0, 50),
      j.error ? j.error.slice(0, 30) : '',
    ]);
    console.log(renderTable(['job', 'status', 'mode', 'started', 'task', 'goal', 'error'], rows));
    return;
  }

  if (action === 'recover') {
    const interrupted = runtime.recoverTasks();
    if (interrupted.length === 0) {
      console.log('No interrupted tasks to recover.');
    } else {
      console.log(`Marked ${interrupted.length} task(s) as INTERRUPTED (were left running by a previous session).`);
      console.log('Manage them with: byai tasks show <id>');
    }
    return;
  }

  if (action === 'trace') {
    if (!runtime.agent) {
      console.log('Agent is not connected. Run: byai ask "<goal>" first.');
      return;
    }
    const trace = runtime.agent.lastTrace;
    if (!trace) {
      console.log('No trace recorded yet. Run: byai ask "<goal>" first.');
      return;
    }
    console.log('Last run trace (read-only):');
    console.log(`  request:   ${trace.request}`);
    console.log(`  status:    ${trace.status}`);
    console.log(`  iterations: ${trace.iterations}`);
    if (trace.plan?.steps?.length) {
      console.log('  plan:');
      trace.plan.steps.forEach((s, i) => console.log(`    ${i + 1}. ${s.description}${s.tool ? ` [${s.tool}]` : ''}`));
    }
    for (const c of trace.toolCalls) {
      const verdict = c.error ? 'FAILED' : c.approved ? 'ok' : 'skipped';
      console.log(`  tool ${c.tool}: ${verdict}${c.error ? ` — ${String(c.error).slice(0, 120)}` : ''}`);
    }
    if (trace.changeSets.length) {
      console.log('  change sets:');
      for (const cs of trace.changeSets) {
        console.log(`    ${cs.created ? 'created' : 'updated'} ${cs.path}`);
        if (cs.diff) console.log(cs.diff.split('\n').slice(0, 40).map((l) => `      ${l}`).join('\n'));
      }
    }
    if (trace.error) console.log(`  error:     ${trace.error.slice(0, 300)}`);
    return;
  }

  if (action === 'show') {
    const id = requirePositional(args, 1, 'task id');
    if (!runtime.agent) {
      console.log('Agent is not connected. No agent tasks recorded.');
      return;
    }
    const tasks = await runtime.agent.listTasks();
    const task = tasks.find((t) => String(t.id).startsWith(id));
    if (!task) {
      console.error(`Task ${id} not found.`);
      process.exitCode = 1;
      return;
    }
    console.log(`Task ${task.id}`);
    console.log(`  status:   ${String(task.status ?? '')}`);
    console.log(`  session:  ${String(task.sessionId ?? '')}`);
    console.log(`  started:  ${String(task.createdAt ?? '')}`);
    if (task.completedAt) console.log(`  ended:    ${String(task.completedAt)}`);
    console.log(`  goal:     ${String(task.goal ?? '')}`);
    if (task.error) console.log(`  error:    ${String(task.error).slice(0, 300)}`);
    const plan = task.plan;
    if (plan && typeof plan === 'object') {
      const p = plan as { steps?: Array<{ description?: string; tool?: string | null }> };
      if (Array.isArray(p.steps) && p.steps.length) {
        console.log('  plan:');
        p.steps.forEach((s, i) => console.log(`    ${i + 1}. ${String(s.description ?? '')}${s.tool ? ` [${s.tool}]` : ''}`));
      }
    }
    return;
  }

  if (action !== 'list') {
    throw new CliUsageError(`Unknown tasks action '${action}'. Use list | show <id> | trace | recover | background.`);
  }

  if (!runtime.agent) {
    console.log('Agent is not connected. No agent tasks recorded.');
    return;
  }
  const tasks = await runtime.agent.listTasks();
  if (tasks.length === 0) {
    console.log('No agent tasks recorded.');
    return;
  }
  const rows = tasks.slice(-50).map((t) => {
    const createdAt = t.createdAt;
    const started = createdAt ? new Date(String(createdAt)) : new Date();
    return [
      String(t.id ?? '').slice(0, 8),
      String(t.status ?? ''),
      started.toISOString().slice(0, 19),
      String(t.goal ?? '').slice(0, 60),
    ];
  });
  console.log(renderTable(['id', 'status', 'started', 'goal'], rows));
}

export const tasksHelp = `Agent tasks: list | show <id> | trace | recover | background`;