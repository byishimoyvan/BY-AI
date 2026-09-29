import os from 'os';
import { PowerShellService } from './powershell';
import { OsInfo } from './types';

/**
 * Real system information for the local machine: OS/build, host, boot time,
 * CPU and physical memory. Queries hit the live machine; a failed query is
 * reported truthfully (field left undefined), never fabricated.
 */
export class SystemInfoService {
  constructor(private ps: PowerShellService) {}

  async info(): Promise<OsInfo> {
    const base = {
      hostname: os.hostname(),
      user: os.userInfo().username,
      arch: os.arch(),
      isWindows: process.platform === 'win32',
    };

    const osFields = await this.ps.fields(
      '$os=Get-CimInstance Win32_OperatingSystem; $cs=Get-CimInstance Win32_ComputerSystem; $tz=(Get-TimeZone).Id; "{0}|{1}|{2}|{3}|{4}|{5}|{6}|{7}|{8}" -f $os.Caption,$os.Version,$os.BuildNumber,$os.Architecture,$cs.Manufacturer,$cs.Model,$cs.TotalPhysicalMemory,$env:COMPUTERNAME,$tz'
    );

    let uptimeSeconds: number | undefined;
    let cpuName: string | undefined;

    const [uptimeOut, cpuOut] = await Promise.all([
      this.ps.run('$os=Get-CimInstance Win32_OperatingSystem; Write-Output ([int](Get-Date).Subtract($os.LastBootUpTime).TotalSeconds)'),
      this.ps.run('$p=Get-CimInstance Win32_Processor; "{0}" -f $p.Name'),
    ]);
    const uptime = uptimeOut.ok ? Number(firstToken(uptimeOut.stdout)) : undefined;
    if (Number.isFinite(uptime)) uptimeSeconds = uptime;
    if (cpuOut.ok) cpuName = firstToken(cpuOut.stdout);

    return {
      ...base,
      os: osFields?.[0] ?? `${os.type()} ${os.release()}`,
      version: osFields?.[1] ? `${osFields[1]}${osFields[2] ? ` (build ${osFields[2]})` : ''}` : os.release(),
      arch: osFields?.[3] || os.arch(),
      manufacturer: osFields?.[4] ?? undefined,
      model: osFields?.[5] ?? undefined,
      physicalMemoryGB: osFields?.[6] ? Math.round((parseFloat(osFields[6]) || 0) / 1024 ** 3 * 10) / 10 : undefined,
      timeZone: osFields?.[8] ?? undefined,
      bootTime: uptimeSeconds !== undefined ? new Date(Date.now() - uptimeSeconds * 1000).toISOString() : undefined,
      uptimeSeconds,
      cpuName,
    };
  }
}

function firstToken(value: string): string {
  return value.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? '';
}