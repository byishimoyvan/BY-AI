import { BYAIRuntime } from '@by-ai-lab/runtime';
import { renderTable } from '../ui';
import { CliUsageError, ParsedArgs, requirePositional } from '../args';
import { confirm } from '../repl';

/**
 * byai services — real Windows service management.
 *
 * list/inspect are SAFE and read-only. start/stop/restart are MEDIUM-risk
 * control actions: the user always sees a preview (SERVICE action, name, risk)
 * and must approve before the service manager changes anything.
 */
export async function servicesCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0] ?? 'list';

  if (action === 'list') {
    const services = await runtime.system.services.list();
    console.log(renderTable(
      ['name', 'status', 'startType', 'displayName'],
      services.map((s) => [s.name, s.status, s.startType, s.displayName])
    ));
    console.log('');
    console.log('Inspect: byai services inspect <name>   Change: byai services start|stop|restart <name> (requires approval)');
    return;
  }

  if (action === 'inspect') {
    const name = requirePositional(args, 1, 'service name');
    const service = await runtime.system.services.inspect(name);
    if (!service) {
      console.log(`Service "${name}" not found.`);
      process.exitCode = 1;
      return;
    }
    console.log(`Service ${service.name}`);
    console.log(`  Display name  ${service.displayName}`);
    console.log(`  Status        ${service.status}`);
    console.log(`  Start type    ${service.startType}`);
    console.log(`  Account       ${service.account ?? 'unknown'}`);
    return;
  }

  if (action === 'start' || action === 'stop' || action === 'restart') {
    const name = requirePositional(args, 1, 'service name');
    const decision = runtime.risk.assess('SERVICE', action);
    console.log('ACTION PREVIEW');
    console.log(`  Kind:  SERVICE`);
    console.log(`  Action: ${action.toUpperCase()} ${name}`);
    console.log(`  Risk:  ${decision.risk} (${decision.reason})`);

    const approved = await confirm(`Perform ${action.toUpperCase()} on service "${name}"?`, false);
    if (!approved) {
      console.log('Cancelled.');
      return;
    }

    const outcome =
      action === 'start' ? await runtime.system.services.start(name)
      : action === 'stop' ? await runtime.system.services.stop(name)
      : await runtime.system.services.restart(name);

    runtime.audit.record({
      user: runtime.localUserId,
      device: 'local-computer',
      environment: 'default',
      action: `SERVICE.${action}`,
      arguments: { name },
      approval: 'APPROVED',
      result: outcome.ok ? 'SUCCESS' : 'FAILED',
      error: outcome.error,
    });

    if (outcome.ok) console.log(`${action.toUpperCase()} ${name} OK (now ${outcome.status ?? 'unknown'}).`);
    else {
      console.log(`${action.toUpperCase()} ${name} failed: ${outcome.error ?? 'unknown error'}`);
      process.exitCode = 1;
    }
    return;
  }

  throw new CliUsageError(`Unknown services action '${action}'. Use list | inspect <name> | start|stop|restart <name>.`);
}