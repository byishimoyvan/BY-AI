import { BYAIRuntime } from '@by-ai-lab/runtime';
import { renderTable } from '../ui';
import { CliUsageError, ParsedArgs, flagString, requirePositional } from '../args';
import { confirm } from '../repl';

export async function devserverCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0] ?? 'list';

  if (action === 'list') {
    const servers = runtime.devServers.list();
    if (servers.length === 0) {
      console.log('No dev servers running. Start one with: byai devserver start <project> [--port <n>]');
      return;
    }
    const rows = servers.map((s) => [
      s.id.slice(0, 8),
      s.project,
      s.status,
      s.port ? `${s.host}:${s.port}` : '-',
      String(s.pid ?? '-'),
      s.startedAt,
    ]);
    console.log(renderTable(['id', 'project', 'status', 'url', 'pid', 'started'], rows));
    return;
  }

  if (action === 'start') {
    const project = requirePositional(args, 1, 'project name');
    const port = flagString(args, 'port') ? Number(flagString(args, 'port')) : undefined;
    if (port !== undefined && (!Number.isFinite(port) || port < 1 || port > 65535)) {
      throw new CliUsageError('--port must be a valid TCP port');
    }
    const allow = await confirm(`Start dev server for "${project}"?`, true);
    if (!allow) {
      console.log('Cancelled.');
      return;
    }
    const record = await runtime.devServers.startProject({ project, port });
    console.log(`Dev server ${record.id} (${record.status})`);
    console.log(`  project: ${record.project}`);
    console.log(`  url:     ${record.host}:${record.port}`);
    if (record.status === 'FAILED') {
      console.log('  The server did not become ready. Check logs: byai devserver logs ' + record.id);
      process.exitCode = 1;
    }
    return;
  }

  if (action === 'stop') {
    const id = requirePositional(args, 1, 'server id');
    const record = await runtime.devServers.stop(id);
    if (!record) {
      console.error(`Dev server ${id} not found.`);
      process.exitCode = 1;
      return;
    }
    console.log(`Dev server ${record.id} (${record.project}) stopped.`);
    return;
  }

  if (action === 'logs') {
    const id = requirePositional(args, 1, 'server id');
    const lines = Number(flagString(args, 'lines') ?? '100');
    const logs = runtime.devServers.logs(id, lines);
    if (logs.length === 0) {
      console.log('No log output yet.');
      return;
    }
    console.log(logs.join('\n'));
    return;
  }

  throw new CliUsageError(`Unknown devserver action '${action}'. Use list | start | stop | logs.`);
}