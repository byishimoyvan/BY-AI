import { BYAIRuntime } from '@by-ai-lab/runtime';
import { renderTable } from '../ui';
import { CliUsageError, ParsedArgs, flagBool, requirePositional } from '../args';

export async function securityCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0] ?? 'scan';

  if (action === 'scan') {
    const scan = await runtime.security.scan();
    const lines = [
      `Scan at ${scan.generatedAt}`,
      `Host: ${scan.host}   User: ${scan.user}   Platform: ${scan.platform}`,
      '',
      `Firewall            ${scan.firewall.status} (${scan.firewall.profiles.map((p) => `${p.name}=${p.enabled ? 'on' : 'off'}`).join(', ') || 'no profiles'})`,
      `Listening processes ${scan.processes.status}`,
      `TCP connections     ${scan.connections.status} (${scan.connections.connections.length} listeners)`,
      `Local users         ${scan.users.status} (${scan.users.names.length})`,
      `Running services    ${scan.services.status} (${scan.services.running.length})`,
    ];
    for (const p of scan.processes.top) {
      lines.push(`    ${p.pid} ${p.name}`);
    }
    console.log(lines.join('\n'));
    return;
  }

  if (action === 'alerts') {
    const alerts = runtime.security.listAlerts();
    const clear = flagBool(args, 'clear');
    if (clear) {
      const cleared = runtime.security.clearAlerts();
      console.log(`Cleared ${cleared} alert(s).`);
      return;
    }
    if (alerts.length === 0) {
      console.log('No security alerts on record.');
      return;
    }
    console.log(renderTable(
      ['severity', 'at', 'source', 'message'],
      alerts.map((a) => [a.severity, a.at, a.source, a.message])
    ));
    return;
  }

  if (action === 'investigate') {
    const target = requirePositional(args, 1, 'target (process name or port)');
    const result = (await runtime.security.investigate(target)) as {
      target: string;
      generatedAt: string;
      processes: string[];
      connections: string[];
    };
    console.log(`Investigation of "${result.target}" at ${result.generatedAt}`);
    console.log('  Processes');
    if (result.processes.length === 0) console.log('    none found');
    for (const p of result.processes) console.log(`    ${p}`);
    console.log('  Listening connections');
    if (result.connections.length === 0) console.log('    none found');
    for (const c of result.connections) console.log(`    ${c}`);
    return;
  }

  if (action === 'firewall') {
    const profiles = await runtime.system.windows.firewallProfiles();
    console.log(renderTable(
      ['profile', 'enabled', 'inbound', 'outbound'],
      profiles.map((p) => [p.name, String(p.enabled), p.defaultInboundAction ?? '', p.defaultOutboundAction ?? ''])
    ));
    console.log('');
    console.log('Firewall state is read-only. BY AI never disables the firewall or its profiles.');
    return;
  }

  if (action === 'approvals') {
    const pending = await runtime.security.pendingApprovals();
    console.log(`${pending} pending approval request(s).`);
    console.log('Review them with: byai approvals list');
    return;
  }

  throw new CliUsageError(`Unknown security action '${action}'. Use scan | alerts | investigate | firewall | approvals.`);
}