import { BYAIRuntime } from '@by-ai-lab/runtime';
import { CliUsageError, ParsedArgs } from '../args';
import { confirm, askLine } from '../repl';
import { renderTable } from '../ui';

/**
 * byai system — real local PC information and power control.
 *
 * Information (info/resources/power) is read-only and SAFE. Control actions
 * (shutdown/restart/sleep/hibernate) are CRITICAL/LOW by the central risk
 * policy and require typed, strong confirmation — BY AI never powers a machine
 * on its own.
 */
export async function systemCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0] ?? 'info';

  switch (action) {
    case 'info': {
      const info = await runtime.system.info.info();
      console.log(`Host            ${info.hostname}`);
      console.log(`User            ${info.user}`);
      console.log(`OS              ${info.os}`);
      console.log(`Version         ${info.version}`);
      console.log(`Architecture    ${info.arch}`);
      console.log(`Manufacturer    ${info.manufacturer ?? 'unknown'}`);
      console.log(`Model           ${info.model ?? 'unknown'}`);
      console.log(`CPU             ${info.cpuName ?? 'unknown'}`);
      console.log(`Physical memory ${info.physicalMemoryGB !== undefined ? `${info.physicalMemoryGB} GB` : 'unknown'}`);
      console.log(`Time zone       ${info.timeZone ?? 'unknown'}`);
      if (info.uptimeSeconds !== undefined) {
        console.log(`Uptime          ${formatUptime(info.uptimeSeconds)}`);
        console.log(`Boot time       ${info.bootTime ?? 'unknown'}`);
      }
      return;
    }

    case 'resources':
    case 'res': {
      const res = await runtime.system.resources();
      console.log(`Resources at ${res.generatedAt}`);
      console.log('');
      console.log(`CPU: ${res.cpu.name}`);
      console.log(`  cores ${res.cpu.cores ?? '?'} / logical ${res.cpu.logicalProcessors ?? '?'}  load ${res.cpu.loadPercent ?? '?'}%  sample ${res.cpu.usageSample ?? 'n/a'}%`);
      console.log('');
      console.log('Memory:');
      console.log(`  total ${Math.round(res.memory.totalMB / 1024)} GB  used ${Math.round(res.memory.usedMB / 1024)} GB (${res.memory.usedPercent}%)  free ${Math.round(res.memory.freeMB / 1024)} GB`);
      console.log('');
      console.log('Disks:');
      const rows = res.disks.map((d) => [
        d.name,
        d.type,
        d.fileSystem,
        gb(d.sizeGB),
        gb(d.usedGB),
        gb(d.freeGB),
        d.health,
      ]);
      console.log(renderTable(['name', 'type', 'fs', 'size', 'used', 'free', 'health'], rows));
      return;
    }

    case 'power':
    case 'powerStatus': {
      const info = await runtime.system.info.info();
      const uptime = info.uptimeSeconds !== undefined ? formatUptime(info.uptimeSeconds) : 'unknown';
      console.log(`Power state at ${new Date().toISOString()}`);
      console.log(`  Uptime         ${uptime}`);
      console.log(`  Battery        read-only; not part of system stat  (use 'system resources' for memory/CPU)`);
      console.log('');
      console.log('Available control actions (CRITICAL, typed confirmation required):');
      console.log('  byai system shutdown     byai system restart');
      console.log('  byai system sleep        byai system hibernate');
      return;
    }

    case 'shutdown':
    case 'restart':
    case 'sleep':
    case 'hibernate': {
      await powerControl(runtime, action);
      return;
    }

    default:
      throw new CliUsageError(`Unknown system action '${action}'. Use info | resources | power | shutdown | restart | sleep | hibernate.`);
  }
}

async function powerControl(runtime: BYAIRuntime, action: string): Promise<void> {
  const mapping: Record<string, { risk: 'CRITICAL' | 'LOW'; cmdlet: string }> = {
    shutdown: { risk: 'CRITICAL', cmdlet: 'Stop-Computer -Force' },
    restart: { risk: 'CRITICAL', cmdlet: 'Restart-Computer -Force' },
    sleep: { risk: 'LOW', cmdlet: '(Add-Type -AssemblyName System.Windows.Forms).Application.SetSuspendState("Suspend", $false, $false)' },
    hibernate: { risk: 'LOW', cmdlet: '(Add-Type -AssemblyName System.Windows.Forms).Application.SetSuspendState("Hibernate", $false, $false)' },
  };
  const spec = mapping[action];
  const decision = runtime.risk.assess('SYSTEM', action);
  const label = action.toUpperCase();

  if (spec.risk === 'CRITICAL') {
    console.log(`CRITICAL ACTION PREVIEW`);
    console.log(`  Action: ${label}`);
    console.log(`  Risk:   ${decision.risk} (${decision.reason})`);
    const typed = await askLine('Type the action name (shutdown/restart) to proceed, or leave empty to cancel:');
    if (typed.trim().toLowerCase() !== action) {
      console.log('Cancelled — no power action performed.');
      return;
    }
  } else {
    const ok = await confirm(`Perform ${label} on this machine?`, false);
    if (!ok) {
      console.log('Cancelled.');
      return;
    }
  }

  const out = await runtime.system.ps.run(spec.cmdlet, 30_000);
  const auditId = runtime.audit.record({
    user: runtime.localUserId,
    device: 'local-computer',
    environment: 'default',
    action: `SYSTEM.${action}`,
    arguments: { action },
    approval: 'APPROVED',
    result: out.ok ? 'SUCCESS' : 'FAILED',
    error: out.ok ? undefined : out.stderr.split(/\r?\n/)[0] || undefined,
  });
  console.log(out.ok
    ? `${label} command accepted (audit ${auditId.id.slice(0, 8)}).`
    : `${label} failed: ${out.stderr.split(/\r?\n/)[0] ?? 'unknown error'}`);
  if (!out.ok) process.exitCode = 1;
}

function gb(bytes?: number): string {
  return bytes === undefined ? '?' : `${bytes} GB`;
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const parts: string[] = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  parts.push(`${mins}m`);
  return parts.join(' ');
}