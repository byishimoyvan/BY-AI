import { BYAIRuntime } from '@by-ai-lab/runtime';
import { renderTable } from '../ui';
import { CliUsageError, ParsedArgs, flagString, requirePositional } from '../args';

/**
 * byai network — real, read-only network management.
 *
 * info/interfaces/ports/connections/ping are SAFE read-only views of live
 * network state. Environments (named trust zones) are held in the device
 * registry and associated with authorized devices.
 */
export async function networkCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0] ?? 'info';

  switch (action) {
    case 'info':
    case 'summary': {
      const info = await runtime.system.network.interfaces();
      console.log('Network overview (read-only)');
      console.log(`  Interfaces   ${info.length} active/TCP-IP interface(s)`);
      for (const i of info) {
        console.log(`   - ${i.name}`);
        console.log(`       type ${i.interfaceType}  status ${i.status}  speed ${i.speedMbps ?? '?'} Mbps`);
        if (i.ipv4?.length) console.log(`       IPv4 ${i.ipv4.join(', ')}`);
        if (i.ipv6?.length) console.log(`       IPv6 ${i.ipv6.join(', ')}`);
        if (i.mac) console.log(`       MAC  ${i.mac}`);
      }
      const environments = runtime.deviceRegistry.listEnvironments();
      if (environments.length) {
        console.log('');
        console.log('Trust environments:');
        for (const e of environments) console.log(`   - ${e.name} (${e.authorizationStatus})`);
      }
      return;
    }

    case 'interfaces': {
      const info = await runtime.system.network.interfaces();
      console.log(renderTable(
        ['name', 'type', 'status', 'ipv4', 'ipv6', 'mac', 'speed(Mbps)'],
        info.map((i) => [i.name, i.interfaceType, i.status, (i.ipv4 ?? []).join(';'), (i.ipv6 ?? []).join(';'), i.mac ?? '', String(i.speedMbps ?? '')])
      ));
      return;
    }

    case 'port': {
      const port = Number(requirePositional(args, 1, 'port'));
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new CliUsageError('network port <n> requires a valid port 1-65535');
      const ports = await runtime.system.network.listeningPorts();
      const match = ports.find((x) => x.port === port);
      if (!match) {
        console.log(`Nothing is listening on port ${port}.`);
        return;
      }
      console.log(`Port ${match.port}: ${match.address ?? '?'} (pid ${match.pid ?? '?'}, ${match.processName ?? 'unknown'})${match.byHomie ? ' — BY HOMIE protected' : ''}`);
      return;
    }

    case 'ports':
    case 'listening': {
      const ports = await runtime.system.network.listeningPorts();
      const port3000 = ports.find((p) => p.port === 3000);
      console.log(renderTable(
        ['port', 'address', 'pid', 'process', 'byHomie'],
        ports.map((p) => [String(p.port), p.address ?? '', String(p.pid ?? ''), p.processName ?? '', p.byHomie ? 'YES' : ''])
      ));
      if (port3000) {
        console.log('');
        console.log('Port 3000 is protected by BY HOMIE — it is never modified or claimed.');
      } else if (ports.length) {
        console.log('');
        console.log('Port 3000 is free — available for `byai devserver` (BY HOMIE protects it once in use).');
      }
      return;
    }

    case 'connections':
    case 'tcp': {
      const conns = await runtime.system.network.tcpConnections();
      console.log(renderTable(
        ['state', 'local', 'remote', 'pid', 'process'],
        conns.map((c) => [
          c.state,
          `${c.localAddress}:${c.localPort}`,
          c.remoteAddress ? `${c.remoteAddress}:${c.remotePort}` : '-',
          String(c.pid ?? ''),
          c.processName ?? '',
        ])
      ));
      console.log('');
      console.log(`${conns.length} TCP connection(s) observed (read-only).`);
      return;
    }

    case 'ping': {
      const host = requirePositional(args, 1, 'host');
      console.log(`Pinging ${host}...`);
      const result = await runtime.system.network.ping(host);
      if (result.ok) console.log(`PING ${host}: OK (${result.received}/${result.sent} replies, avg ${result.roundTripMs?.toFixed(1) ?? '?'} ms)`);
      else {
        console.log(`PING ${host}: host unreachable (${result.error ?? ''})`);
        process.exitCode = 1;
      }
      return;
    }

    case 'environments':
    case 'env-list': {
      const environments = runtime.deviceRegistry.listEnvironments();
      console.log(renderTable(
        ['id', 'name', 'status', 'createdAt'],
        environments.map((e) => [e.id, e.name, e.authorizationStatus, e.createdAt])
      ));
      return;
    }

    case 'env-create': {
      const name = requirePositional(args, 1, 'environment name');
      const description = flagString(args, 'description');
      const env = runtime.deviceRegistry.createEnvironment({ name, description });
      runtime.audit.record({
        user: runtime.localUserId,
        device: 'local-computer',
        environment: env.id,
        action: 'NETWORK.environmentCreate',
        arguments: { id: env.id, name },
        approval: 'APPROVED',
        result: 'SUCCESS',
      });
      console.log(`Environment "${env.name}" created (id ${env.id}).`);
      return;
    }

    default:
      throw new CliUsageError(`Unknown network action '${action}'. Use info | interfaces | ports | connections | ping <host> | environments | env-create <id> --label <label>.`);
  }
}