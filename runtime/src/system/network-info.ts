import { PowerShellService } from './powershell';
import {
  ListeningPort,
  NetworkConnection,
  NetworkInterfaceInfo,
  PingResult,
} from './types';

const HOST_PATTERN = /^[a-zA-Z0-9.:_-]+$/;
const PING_COUNT = 4;

/**
 * Real local network information: adapters/interfaces, TCP connections,
 * listening ports and single-host ping diagnostics. read-only — nothing here
 * scans networks, probes random hosts, or modifies interfaces. Port 3000 is
 * BY HOMIE territory: it is reported (DETECTED/NOT_TOUCHED) and never used.
 */
export class NetworkInfoService {
  constructor(
    private ps: PowerShellService,
    private checkByHomiePort: (port: number) => Promise<boolean> = async () => true
  ) {}

  async interfaces(): Promise<NetworkInterfaceInfo[]> {
    const [adapters, ipv4Rows, ipv6Rows] = await Promise.all([
      this.ps.rows(
        `Get-NetAdapter -IncludeHidden -ErrorAction SilentlyContinue | Select-Object Name,Status,InterfaceType,MacAddress,LinkSpeed | ConvertTo-Csv -NoTypeInformation`
      ),
      this.ps.rows(`Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object InterfaceAlias,IPAddress | ConvertTo-Csv -NoTypeInformation`),
      this.ps.rows(`Get-NetIPAddress -AddressFamily IPv6 -ErrorAction SilentlyContinue | Select-Object InterfaceAlias,IPAddress | ConvertTo-Csv -NoTypeInformation`),
    ]);

    const v4 = new Map<string, string[]>();
    const v6 = new Map<string, string[]>();
    for (const r of ipv4Rows) {
      const name = r[0] ?? '';
      if (name) v4.set(name, [...(v4.get(name) ?? []), r[1] ?? '']);
    }
    for (const r of ipv6Rows) {
      const name = r[0] ?? '';
      if (name) v6.set(name, [...(v6.get(name) ?? []), r[1] ?? '']);
    }

    return adapters.map((r) => ({
      name: r[0] ?? '',
      status: r[1] ?? 'Unknown',
      interfaceType: r[2] ?? '',
      mac: r[3] ?? '',
      speedMbps: r[4] ? Math.round(Number(r[4]) / 1_000_000) : undefined,
      ipv4: v4.get(r[0] ?? '') ?? [],
      ipv6: v6.get(r[0] ?? '') ?? [],
    }));
  }

  async tcpConnections(limit = 100): Promise<NetworkConnection[]> {
    const rows = await this.ps.rows(
      `$map=@{}; Get-Process -ErrorAction SilentlyContinue | ForEach-Object { $map[[int]$_.Id]=$_.ProcessName }; Get-NetTCPConnection | Select-Object -First ${Math.min(Math.max(1, Math.floor(limit)), 500)} LocalAddress,LocalPort,RemoteAddress,RemotePort,State,OwningProcess | ForEach-Object { $o=[int]$_.OwningProcess; [PSCustomObject]@{LocalAddress=[string]$_.LocalAddress;LocalPort=[int]$_.LocalPort;RemoteAddress=[string]$_.RemoteAddress;RemotePort=[int]$_.RemotePort;State=[string]$_.State;Pid=$o;Process=$map[$o]} } | ConvertTo-Csv -NoTypeInformation`,
      15_000
    );
    return rows.map((r) => ({
      localAddress: r[0] ?? '',
      localPort: Number(r[1]) || 0,
      remoteAddress: r[2] ?? '',
      remotePort: Number(r[3]) || 0,
      state: r[4] ?? '',
      pid: Number(r[5]) || 0,
      processName: r[6] || undefined,
    }));
  }

  async listeningPorts(limit = 120): Promise<ListeningPort[]> {
    const rows = await this.ps.rows(
      `$map=@{}; Get-Process -ErrorAction SilentlyContinue | ForEach-Object { $map[[int]$_.Id]=$_.ProcessName }; Get-NetTCPConnection -State Listen | Select-Object -First ${Math.min(Math.max(1, Math.floor(limit)), 500)} LocalAddress,LocalPort,OwningProcess | ForEach-Object { $o=[int]$_.OwningProcess; [PSCustomObject]@{Address=[string]$_.LocalAddress;Port=[int]$_.LocalPort;Pid=$o;Process=$map[$o]} } | ConvertTo-Csv -NoTypeInformation`,
      15_000
    );
    const ports = await Promise.all(
      rows.map(async (r) => {
        const port = Number(r[1]) || 0;
        return {
          address: r[0] ?? '',
          port,
          pid: Number(r[2]) || 0,
          processName: r[3] || undefined,
          byHomie: port === 3000 ? await this.checkByHomiePort(3000) : undefined,
        };
      })
    );
    return ports.sort((a, b) => a.port - b.port);
  }

  async ping(host: string, timeoutMs = 15_000): Promise<PingResult> {
    if (!HOST_PATTERN.test(host)) {
      return { host, ok: false, sent: 0, received: 0, lossPercent: 100, error: 'invalid host' };
    }
    const out = await this.ps.run(`ping.exe -n ${PING_COUNT} ${host}`, timeoutMs);
    const replyCount = (out.stdout.match(/Reply from\s/gi) ?? []).length;
    const addrMatch = out.stdout.match(/Reply from\s+(?:\[?)([0-9.:a-fA-F]+)(?:\]?):/);
    const timeMatches = out.stdout.match(/time[=<]\s*(\d+)ms/gi) ?? [];
    const roundTrip = timeMatches.length
      ? Math.round(timeMatches.reduce((acc, t) => acc + (Number(t.replace(/[^0-9]/g, '')) || 0), 0) / timeMatches.length)
      : undefined;

    return {
      host,
      ok: replyCount > 0,
      resolved: addrMatch?.[1],
      sent: PING_COUNT,
      received: replyCount,
      lossPercent: Math.round(((PING_COUNT - replyCount) / PING_COUNT) * 100),
      roundTripMs: roundTrip,
      error: !out.ok && !replyCount ? out.stderr.split(/\r?\n/)[0] || undefined : undefined,
    };
  }
}