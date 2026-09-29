import { BYAIRuntime, DeviceConnector, RemoteCommandOutcome, SENSITIVE_CAPABILITIES } from '@by-ai-lab/runtime';
import { MockDeviceConnector } from '../../../labs/mock-device/src/index';
import { renderTable } from '../ui';
import { CliUsageError, ParsedArgs, flagBool, flagString, requirePositional } from '../args';
import { confirm, isInteractive, askLine } from '../repl';

/**
 * byai devices — Phase 8 authorized device management.
 *
 * Discovery is NOT authorization. A device must move DISCOVERED -> PAIRED ->
 * AUTHORIZED through explicit user actions, and every remote command/file runs
 * through the shared risk + approval + audit pipeline. `--mock` registers the
 * DEMO/MOCK lab device (simulated, no network).
 */
export async function devicesCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0] ?? 'list';

  switch (action) {
    case 'list': {
      const devices = runtime.deviceRegistry.list(true);
      const rows = devices.map((d) => [
        d.id,
        d.name,
        d.kind,
        d.host,
        d.environment,
        d.state,
        String(d.capabilities.length),
        d.mock ? 'DEMO' : '',
        runtime.connectors.has(d.id) ? 'connected' : '',
      ]);
      console.log(renderTable(['id', 'name', 'kind', 'host', 'env', 'state', 'caps', 'mock', 'transport'], rows));
      console.log('');
      console.log('Trust environments: ' + runtime.deviceRegistry.listEnvironments().map((e) => e.name).join(', '));

      const legacy = runtime.devices.list();
      if (legacy.length > 0) {
        console.log('');
        console.log('Legacy paired devices (Phase 1/2 pairing model — kept for compatibility):');
        console.log(renderTable(['id', 'name', 'host', 'status', 'authorized'], legacy.map((d) => [d.id, d.name, d.host, d.status, String(d.authorized)])));
      }
      return;
    }

    case 'discover': {
      const mock = flagBool(args, 'mock');
      if (mock) {
        await discoverMock(runtime, args);
        return;
      }
      const name = flagString(args, 'name');
      const host = flagString(args, 'host');
      if (!name || !host) throw new CliUsageError('devices discover --mock, or devices discover --name <name> --host <host>');
      const risk = runtime.risk.assess('DEVICE', 'discover');
      console.log(`ACTION PREVIEW  Risk: ${risk.risk} (${risk.reason})`);
      const ok = await confirm(`Register discovered device "${name}" at ${host}?`, false);
      if (!ok) {
        console.log('Cancelled.');
        return;
      }
      const device = runtime.deviceRegistry.discover({ name, host, kind: 'remote', notes: 'discovered by CLI' });
      console.log(`Discovered ${device.name} (${device.host}) as ${device.id} [DISCOVERED]`);
      console.log('Discovery is not authorization. Next: byai devices pair <id>');
      return;
    }

    case 'pair': {
      const id = requirePositional(args, 1, 'device id');
      const device = runtime.deviceRegistry.get(id);
      const risk = runtime.risk.assess('DEVICE', 'pair');
      console.log(`ACTION PREVIEW  Device: ${device.name}  Risk: ${risk.risk} (${risk.reason})`);
      const ok = await confirm(`Pair "${device.name}" (host ${device.host})?`, false);
      if (!ok) {
        console.log('Pairing cancelled.');
        return;
      }
      const paired = runtime.deviceRegistry.pair(id);
      console.log(`${paired.name} is now ${paired.state} — ready for explicit authorization.`);
      return;
    }

    case 'authorize':
    case 'authorise': {
      const id = requirePositional(args, 1, 'device id');
      const device = runtime.deviceRegistry.get(id);
      const rawCaps = flagString(args, 'capabilities');
      const requested: string[] = rawCaps ? rawCaps.split(',').map((c) => c.trim()).filter(Boolean) : [];
      const sensitive = requested.filter((c) => (SENSITIVE_CAPABILITIES as readonly string[]).includes(c.toUpperCase()));

      console.log('AUTHORIZATION PREVIEW');
      console.log(`  Device: ${device.name} (${device.id})`);
      console.log(`  State:  ${device.state}`);
      const risk = runtime.risk.assess('DEVICE', 'authorize');
      console.log(`  Risk:   ${risk.risk} (${risk.reason})`);
      if (sensitive.length > 0) {
        console.log(`  WARNING: sensitive capability request: ${sensitive.join(', ')}`);
        console.log('  Screen/Audio/Camera capture is surveillance-class. It needs a typed GRANT below.');
      }

      const authorized = await confirm('This grants CONTROL capabilities on this device. Continue?', false);
      if (!authorized) {
        console.log('Authorization cancelled.');
        return;
      }
      if (sensitive.length > 0) {
        const typed = await askLine('Type the word GRANT to authorize sensitive capture capabilities:');
        if (typed.trim().toUpperCase() !== 'GRANT') {
          console.log('Sensitive-grant cancelled.');
          return;
        }
      }

      const record = runtime.deviceRegistry.authorize(id, { capabilities: requested });
      if (record.mock) registerMockConnector(runtime, record);
      console.log(`${record.name} AUTHORIZED (v${record.authorizationVersion}).`);
      console.log(`  Capabilities: ${record.capabilities.join(', ')}`);
      if (record.mock) console.log('  Transport: DEMO/MOCK connector attached (clearly labeled; no real network).');
      return;
    }

    case 'revoke': {
      const id = requirePositional(args, 1, 'device id');
      const reason = flagString(args, 'reason');
      const device = runtime.deviceRegistry.get(id);
      console.log(`REVOKE PREVIEW  Device: ${device.name} (currently ${device.state})`);
      const ok = await confirm(`Revoke authorization for "${device.name}"? All remote actions will be blocked.`, false);
      if (!ok) {
        console.log('Revocation cancelled.');
        return;
      }
      const record = runtime.deviceRegistry.revoke(id, reason);
      console.log(`${record.name} revoked (${record.revokedReason ?? 'no reason given'}).`);
      return;
    }

    case 'block': {
      const id = requirePositional(args, 1, 'device id');
      const reason = flagString(args, 'reason');
      const device = runtime.deviceRegistry.get(id);
      const ok = await confirm(`BLOCK device "${device.name}"? Blocked devices are terminal in this registry.`, false);
      if (!ok) {
        console.log('Block cancelled.');
        return;
      }
      runtime.deviceRegistry.block(id, reason ?? 'blocked by user');
      console.log(`${device.name} blocked.`);
      return;
    }

    case 'inspect':
    case 'info': {
      const id = requirePositional(args, 1, 'device id');
      const device = runtime.deviceRegistry.get(id);
      console.log(`Device ${device.id}`);
      console.log(`  Name        ${device.name}`);
      console.log(`  Kind        ${device.kind}${device.mock ? '  (DEMO/MOCK — simulated, not a real machine)' : ''}`);
      console.log(`  Host        ${device.host}`);
      console.log(`  State       ${device.state}`);
      console.log(`  Environment ${device.environment}`);
      console.log(`  Owner       ${device.owner}`);
      console.log(`  Capabilities ${device.capabilities.join(', ') || '(none)'}`);
      if (device.discoveredAt) console.log(`  Discovered  ${device.discoveredAt}`);
      if (device.pairedAt) console.log(`  Paired      ${device.pairedAt}`);
      if (device.authorizationDate) console.log(`  Authorized  ${device.authorizationDate}`);
      if (device.lastSeen) console.log(`  Last seen   ${device.lastSeen}`);
      const transport = runtime.connectors.get(id);
      console.log(`  Transport   ${transport ? `${transport.kind} (connected)` : 'none registered'}`);
      if (id === 'local-computer') console.log('  (This is the local machine; read-only system queries are always available.)');
      return;
    }

case 'health': {
      const id = requirePositional(args, 1, 'device id');
      ensureMockConnector(runtime, id);
      const device = runtime.deviceRegistry.get(id);
      const connector = runtime.connectors.get(id);
      if (!connector) {
        console.log(`${device.name} has no live transport (state ${device.state}). Use inspect to see registration.`);
        process.exitCode = 1;
        return;
      }
      const health = await connector.health();
      const info = (await connector.systemInfo()) as Record<string, unknown>;
      console.log(`${device.name}: ${health.ok ? 'HEALTHY' : 'UNHEALTHY'} (${health.message})`);
      if (device.mock) console.log('  DEMO/MOCK device — health is simulated.');
      console.log(`  Reported by connector: ${JSON.stringify(info).slice(0, 200)}`);
      if (!health.ok || !info) process.exitCode = 1;
      return;
    }

    case 'exec': {
      const id = requirePositional(args, 1, 'device id');
      const command = requirePositional(args, 2, 'command');
      const cwd = flagString(args, 'cwd');
      const outcome = await runRemoteCommand(runtime, id, command, cwd);
      if (!outcome.ok) process.exitCode = 1;
      return;
    }

    case 'files': {
      const id = requirePositional(args, 1, 'device id');
      ensureMockConnector(runtime, id);
      const sub = args.positional[2] ?? 'ls';
      if (sub === 'ls' || sub === 'list') {
        const target = args.positional[3] ?? '/';
        const outcome = await runtime.remoteFiles.list(id, target);
        if (!outcome.ok) {
          console.log(`Error: ${outcome.error ?? 'unknown error'}`);
          process.exitCode = 1;
          return;
        }
        const entries = outcome.data as Array<{ name: string; path: string; type: string; sizeBytes?: number }>;
        console.log(renderTable(['name', 'type', 'size(bytes)', 'path'], entries.map((e) => [e.name, e.type, e.sizeBytes !== undefined ? String(e.sizeBytes) : '', e.path])));
        return;
      }
      if (sub === 'read' || sub === 'cat') {
        const target = requirePositional(args, 3, 'file path');
        const outcome = await runtime.remoteFiles.read(id, target);
        if (!outcome.ok) {
          console.log(`Error: ${outcome.error ?? 'unknown error'}`);
          process.exitCode = 1;
          return;
        }
        const data = outcome.data as { path: string; content: string; truncated: boolean };
        process.stdout.write(data.content);
        if (!data.content.endsWith('\n')) console.log('');
        if (data.truncated) console.log('\n[truncated by BY AI]');
        return;
      }
      if (sub === 'write') {
        const target = requirePositional(args, 3, 'file path');
        const content = flagString(args, 'content');
        if (content === undefined) throw new CliUsageError('devices files write <id> <path> --content "<text>"');
        const decider = makeDecider(runtime, `write file ${target}`);
        const outcome = await runtime.remoteFiles.write(id, target, content, decider);
        if (outcome.ok) console.log(`Wrote ${target} on ${outcome.deviceName}.`);
        else {
          console.log(`Write rejected or failed: ${outcome.error ?? 'no approval'}`);
          process.exitCode = 1;
        }
        return;
      }
      if (sub === 'delete' || sub === 'rm') {
        const target = requirePositional(args, 3, 'file path');
        const decider = makeDecider(runtime, `DELETE file ${target}`);
        const outcome = await runtime.remoteFiles.delete(id, target, decider);
        if (outcome.ok) console.log(`Deleted ${target} on ${outcome.deviceName}.`);
        else {
          console.log(`Delete rejected or failed: ${outcome.error ?? 'no approval'}`);
          process.exitCode = 1;
        }
        return;
      }
      throw new CliUsageError('devices files <id> ls|list [path] | read|cat <path> | write <path> --content <text> | delete|rm <path>');
    }

    case 'connect': {
      const id = requirePositional(args, 1, 'device id');
      const device = runtime.deviceRegistry.get(id);
      if (!device) throw new CliUsageError(`Device ${id} not found.`);
      if (runtime.connectors.has(id)) {
        console.log(`${device.name} already has a live transport (${runtime.connectors.get(id)?.kind}).`);
        return;
      }
      const risk = runtime.risk.assess('DEVICE', 'connect');
      console.log(`ACTION PREVIEW  Device: ${device.name} (${device.state})  Risk: ${risk.risk} (${risk.reason})`);
      if (!device.mock) {
        console.log('Real transports are attached by the runtime owner (daemon/IPC). For a demo, connect a mock device.');
        return;
      }
      const ok = await confirm(`Attach the DEMO/MOCK transport to "${device.name}" (current process only)?`, false);
      if (!ok) {
        console.log('Cancelled.');
        return;
      }
      registerMockConnector(runtime, device);
      console.log(`Transport attached: ${device.name} now reachable in this process (DEMO/MOCK, no real network).`);
      return;
    }

    case 'agent': {
      const sub = args.positional[1] ?? 'status';
      if (sub === 'prepare') {
        const risk = runtime.risk.assess('DEVICE', 'agentPrepare');
        console.log(`ACTION PREVIEW  Risk: ${risk.risk} (${risk.reason})`);
        const ok = await confirm('Prepare the BY AI remote agent instructions for this PC?', false);
        if (!ok) {
          console.log('Cancelled.');
          return;
        }
        runtime.audit.record({
          user: runtime.localUserId,
          device: 'local-computer',
          environment: 'default',
          action: 'DEVICE.agentPrepare',
          arguments: {},
          approval: 'APPROVED',
          result: 'SUCCESS',
        });
        console.log('');
        console.log('BY AI Remote Agent — prepared by explicit request only.');
        console.log('  The agent (agent/ service) is NOT auto-installed. To connect a second machine:');
        console.log('    1. Install this workspace on the target machine (npm install, .env).');
        console.log('    2. Start the agent: npm run start -- --agent  (or create a Windows service).');
        console.log('    3. Discover/pair/authorize it here with byai devices.');
        console.log('  No covert silent install is performed or supported.');
        return;
      }
      const enable = flagBool(args, 'on');
      const disable = flagBool(args, 'off');
      if ((enable && disable) || (!enable && !disable)) {
        throw new CliUsageError('devices agent --on | --off | prepare');
      }
      const device = runtime.devices.setAgentEnabled(enable);
      console.log(`BY AI agent on ${device.name} is now ${device.agentEnabled ? 'ENABLED' : 'DISABLED'}.`);
      return;
    }

    case 'assist': {
      const sub = args.positional[1] ?? 'list';
      if (sub === 'list') {
        const sessions = runtime.assist.list();
        if (sessions.length === 0) {
          console.log('No assist sessions.');
          return;
        }
        console.log(renderTable(['id', 'device', 'status', 'created', 'started'], sessions.map((s) => [s.id, s.deviceName, s.status, s.createdAt, s.startedAt ?? ''])));
        return;
      }
      const id = requirePositional(args, 2, 'session id');
      if (sub === 'request') {
        const device = runtime.deviceRegistry.get(id);
        const risk = runtime.risk.assess('REMOTE', 'session.request');
        console.log(`ACTION PREVIEW  Device: ${device.name}  Risk: ${risk.risk} (${risk.reason})`);
        const ok = await confirm(`Request an assisted session with "${device.name}"?`, false);
        if (!ok) {
          console.log('Cancelled.');
          return;
        }
        const session = runtime.assist.request(id);
        console.log(`Assist session ${session.id} requested (TTL 30 min). Approve: byai devices assist approve ${session.id}`);
        return;
      }
      if (sub === 'approve') {
        const ok = await confirm('Approve this assisted session?', false);
        if (!ok) {
          console.log('Cancelled.');
          return;
        }
        const session = runtime.assist.approve(id);
        console.log(`Assist session ${session.id} APPROVED. Start: byai devices assist start ${session.id}`);
        return;
      }
      if (sub === 'start') {
        const session = runtime.assist.start(id);
        console.log(`Assist session ${session.id} ACTIVE for ${session.deviceName}. End: byai devices assist end ${session.id}`);
        return;
      }
      if (sub === 'end') {
        const session = runtime.assist.end(id);
        console.log(`Assist session ${session.id} ENDED (${session.deviceName}).`);
        return;
      }
      throw new CliUsageError('devices assist list | request <device-id> | approve <session-id> | start <session-id> | end <session-id>');
    }

    case 'unpair': {
      const id = requirePositional(args, 1, 'device id');
      const removed = runtime.devices.unpair(id);
      console.log(removed ? `Unpaired legacy device ${id}.` : `Legacy device ${id} not found.`);
      if (!removed) process.exitCode = 1;
      return;
    }

    case 'forget':
    case 'remove': {
      const id = requirePositional(args, 1, 'device id');
      if (id === 'local-computer') {
        console.log('Cannot remove the local machine.');
        process.exitCode = 1;
        return;
      }
      const ok = await confirm(`Remove device ${id} from the registry (audit kept)?`, false);
      if (!ok) {
        console.log('Cancelled.');
        return;
      }
      const removed = runtime.deviceRegistry.remove(id);
      runtime.connectors.delete(id);
      console.log(removed ? `Removed ${id} from the registry.` : `Device ${id} not found.`);
      if (!removed) process.exitCode = 1;
      return;
    }

    default:
      throw new CliUsageError(
        `Unknown devices action '${action}'. Use list | discover | pair | authorize | revoke | block | inspect | health | connect | exec | files | agent | assist | forget | unpair.`
      );
  }
}

async function discoverMock(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  console.log('DEMO/MOCK device — fully simulated. It does NOT touch a real network or machine.');
  const risk = runtime.risk.assess('DEVICE', 'discover');
  const ok = await confirm(`Register the DEMO/MOCK lab device? (Risk: ${risk.risk})`, false);
  if (!ok) {
    console.log('Cancelled.');
    return;
  }
  const name = flagString(args, 'name') ?? 'MOCK Lab PC';
  const device = runtime.deviceRegistry.discover({
    name,
    host: '127.0.0.1',
    kind: 'remote',
    mock: true,
    fingerprint: 'mock-lab',
    notes: 'DEMO MOCK device — simulated transport, never a real machine.',
  });
  console.log(`Registered DEMO/MOCK device as ${device.id} [DISCOVERED]`);
  console.log('Next: byai devices pair <id>  then  byai devices authorize <id>');
}

function registerMockConnector(runtime: BYAIRuntime, device: { id: string }): void {
  const connector: DeviceConnector = new MockDeviceConnector(device.id);
  runtime.registerDeviceConnector(device.id, connector);
}

function ensureMockConnector(runtime: BYAIRuntime, id: string): void {
  const device = runtime.deviceRegistry.get(id);
  if (device && device.mock && !runtime.connectors.has(id)) registerMockConnector(runtime, device);
}

async function runRemoteCommand(runtime: BYAIRuntime, deviceId: string, command: string, cwd?: string): Promise<RemoteCommandOutcome> {
    const device = runtime.deviceRegistry.get(deviceId);
    if (device?.mock) ensureMockConnector(runtime, deviceId);
  const risk = runtime.risk.assess('REMOTE', 'exec');
  console.log(`ACTION PREVIEW`);
  console.log(`  Device: ${device.name} (${device.state})`);
  console.log(`  Kind:   REMOTE ${device.mock ? 'DEMO/MOCK (simulated)' : device.kind}`);
  console.log(`  Risk:   ${risk.risk} (${risk.reason})`);

  const decider = makeDecider(runtime, `run command on ${device.name}`);
  const outcome = await runtime.remote.execute(deviceId, { command, cwd }, decider);
  if (outcome.blocked) {
    console.log(`BLOCKED by policy: ${outcome.error ?? 'blocked'}`);
    return outcome;
  }
  if (!outcome.approved || !outcome.ok) {
    console.log(outcome.error ?? (outcome.approved ? 'command failed' : 'not approved'));
    return outcome;
  }
  const result = outcome.result!;
  if (result.stdout) {
    process.stdout.write(result.stdout);
    if (!result.stdout.endsWith('\n')) console.log('');
  }
  if (result.stderr) {
    process.stderr.write(result.stderr);
    if (!result.stderr.endsWith('\n')) console.error('');
  }
  if (result.timedOut) console.error(`[timed out]`);
  if (result.truncated) console.error('[output truncated by BY AI]');
  console.log(`exit ${result.exitCode}  (${result.durationMs} ms, audit ${String(outcome.auditId).slice(0, 8)})`);
  return outcome;
}

function makeDecider(_runtime: BYAIRuntime, what: string) {
  return async (): Promise<boolean> => {
    if (!isInteractive()) {
      console.log('  Approvals cannot be collected without an interactive terminal — rejected.');
      return false;
    }
    return confirm(`APPROVE: ${what}?`, false);
  };
}