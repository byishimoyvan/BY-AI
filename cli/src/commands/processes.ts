import { BYAIRuntime } from '@by-ai-lab/runtime';
import { renderTable } from '../ui';
import { CliUsageError, ParsedArgs, requirePositional } from '../args';
import { confirm } from '../repl';

/**
 * byai processes / process — list, inspect and stop real processes.
 *
 * list/inspect/query are SAFE read-only views. stop is a HIGH-risk control
 * action: the user sees a preview (PROCESS action, pid, name, risk) and must
 * explicitly approve before BY AI terminates anything. BY AI never stops the
 * runtime itself or arbitrary processes without this approval.
 */
export async function processesCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0] ?? 'list';

  if (action === 'list') {
    const scan = await runtime.security.scan();
    const top = scan.processes.top.map((p) => [String(p.pid), p.name]);

    const owned = runtime.devServers.list().filter((s) => s.pid);
    const ownedRows = owned.map((s) => [String(s.pid), s.id.slice(0, 8), s.command.slice(0, 50), s.status]);
    if (ownedRows.length) {
      console.log('BY AI-owned processes (restart with byai devserver):');
      console.log(renderTable(['pid', 'id', 'command', 'status'], ownedRows));
      console.log('');
    }

    console.log('Top system processes (read-only view):');
    console.log(renderTable(['pid', 'name'], top));
    console.log('');
    console.log('Inspect with: byai process inspect <pid>   Stop with: byai process stop <pid> (requires approval)');
    return;
  }

  if (action === 'inspect' || action === 'query') {
    const target = requirePositional(args, 1, 'pid or process name');
    const pid = Number(target);
    if (Number.isInteger(pid) && pid > 0) {
      const proc = await runtime.system.processes.inspect(pid);
      if (!proc) {
        console.log(`Process ${pid} not found.`);
        process.exitCode = 1;
        return;
      }
      printProcess(proc);
      const info = (await runtime.security.investigate(target)) as { connections?: Array<Record<string, string>> };
      const conns = info.connections ?? [];
      if (conns.length) {
        console.log('  Listening connections:');
        for (const c of conns) console.log(`    ${c.LocalPort} (pid ${c.OwningProcess ?? '?'})`);
      }
      return;
    }
    const results = await runtime.system.processes.query(target);
    if (results.length === 0) {
      console.log(`No processes match "${target}".`);
      process.exitCode = 1;
      return;
    }
    console.log(renderTable(['pid', 'name', 'mem(MB)', 'cpu(s)', 'path'], results.map((p) => [
      String(p.pid), p.name, String(p.memoryMB ?? ''), p.cpuSeconds !== undefined ? String(Math.round(p.cpuSeconds)) : '', p.path ?? '',
    ])));
    return;
  }

  if (action === 'stop' || action === 'kill') {
    const pidRaw = requirePositional(args, 1, 'pid');
    const pid = Number(pidRaw);
    if (!Number.isInteger(pid) || pid <= 0) throw new CliUsageError('pid must be a positive integer');

    if (pid === process.pid) {
      console.log('This is the BY AI runtime itself. Stop it with: byai stop');
      process.exitCode = 1;
      return;
    }

    const proc = await runtime.system.processes.inspect(pid);
    const decision = runtime.risk.assess('PROCESS', 'stop');
    console.log('ACTION PREVIEW');
    console.log(`  Kind:  PROCESS`);
    console.log(`  PID:   ${pid}`);
    console.log(`  Name:  ${proc?.name ?? 'unknown'}`);
    console.log(`  Risk:  ${decision.risk} (${decision.reason})`);

    const approved = await confirm('Terminate this process? BY AI requires your explicit approval.', false);
    if (!approved) {
      console.log('Cancelled.');
      return;
    }

    const outcome = await runtime.system.processes.stop(pid);
    const auditId = runtime.audit.record({
      user: runtime.localUserId,
      device: 'local-computer',
      environment: 'default',
      action: 'PROCESS.stop',
      arguments: { pid, name: proc?.name },
      approval: 'APPROVED',
      result: outcome.ok ? 'SUCCESS' : 'FAILED',
      error: outcome.error,
    });
    if (outcome.ok) console.log(`Stopped process ${pid} (${proc?.name ?? 'unknown'}). audit ${auditId.id.slice(0, 8)}`);
    else {
      console.log(`Could not stop process ${pid}: ${outcome.error ?? 'unknown error'}`);
      process.exitCode = 1;
    }
    return;
  }

  throw new CliUsageError(`Unknown processes action '${action}'. Use list | inspect <pid|name> | stop <pid>.`);
}

function printProcess(p: { pid: number; name: string; cpuSeconds?: number; memoryMB?: number; path?: string; startedAt?: string; }) {
  console.log(`Process ${p.pid}`);
  console.log(`  Name      ${p.name}`);
  console.log(`  Memory    ${p.memoryMB !== undefined ? `${p.memoryMB} MB` : 'unknown'}`);
  console.log(`  CPU time  ${p.cpuSeconds !== undefined ? `${Math.round(p.cpuSeconds)}s` : 'unknown'}`);
  console.log(`  Path      ${p.path ?? 'unknown'}`);
  console.log(`  Started   ${p.startedAt ?? 'unknown'}`);
}