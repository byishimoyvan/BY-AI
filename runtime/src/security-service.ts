import os from 'os';
import { ShellExecutor } from '@by-ai-lab/executor';
import { StateStore } from './state';
import { RuntimeLogger } from './logging';

export interface SecurityAlert {
  id: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  source: string;
  message: string;
  at: string;
}

export interface FirewallProfileInfo {
  name: string;
  enabled: boolean;
}

export interface ProcessInfo {
  pid: number;
  name: string;
}

export interface ConnectionInfo {
  localAddress: string;
  localPort: number;
  remoteAddress: string;
  remotePort: number;
  state: string;
  owningProcess: string;
  pid: number;
}

export interface SecurityScanResult {
  generatedAt: string;
  host: string;
  user: string;
  platform: string;
  firewall: { status: 'OK' | 'WARNING' | 'UNKNOWN'; profiles: FirewallProfileInfo[] };
  processes: { status: 'OK' | 'UNKNOWN'; top: ProcessInfo[] };
  connections: { status: 'OK' | 'UNKNOWN'; connections: ConnectionInfo[] };
  users: { status: 'OK' | 'UNKNOWN'; names: string[] };
  services: { status: 'OK' | 'UNKNOWN'; running: string[] };
  tools: string[];
}

const ALERTS_KEY = 'security.alerts';

/**
 * Real security telemetry for the local machine. Every query is read-only and
 * executed through the controlled shell executor; results come from live
 * system queries (firewall profiles, processes, TCP connections, local users,
 * running services). No data is fabricated: failed queries are reported as
 * UNKNOWN.
 */
export class SecurityService {
  constructor(
    private executor: ShellExecutor,
    private state: StateStore,
    private logger: RuntimeLogger,
    private workspaceRoot: string
  ) {}

  private async run(command: string): Promise<{ ok: boolean; stdout: string }> {
    try {
      const res = await this.executor.execute({
        command,
        cwd: this.workspaceRoot,
        timeoutMs: 15_000,
      });
      return { ok: res.exitCode === 0, stdout: res.stdout };
    } catch {
      return { ok: false, stdout: '' };
    }
  }

  private parseLines(value: string): string[] {
    return value
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
  }

  private parseCsvRows(value: string): string[] {
    return this.parseLines(value).slice(1); // skip header
  }

  private parseFirewallProfiles(raw: string): FirewallProfileInfo[] {
    // PS: "Name=... Enabled=..." via ConvertTo-Csv
    return raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(1)
      .map((l) => {
        const cells = l.split(',').map((c) => c.replace(/^"|"$/g, ''));
        return { name: cells[0] ?? '?', enabled: (cells[1] ?? '').toLowerCase() === 'true' };
      });
  }

  async scan(): Promise<SecurityScanResult> {
    const generatedAt = new Date().toISOString();
    const host = os.hostname();
    const user = os.userInfo().username;
    const platform = `${os.platform()} ${os.release()}`;

    const [fw, procs, conns, users, services] = await Promise.all([
      this.run(
        'Get-NetFirewallProfile | Select-Object Name,Enabled | Sort-Object Name | ConvertTo-Csv -NoTypeInformation'
      ),
      this.run(
        'Get-Process | Sort-Object WS -Descending | Select-Object -First 15 Id,ProcessName | ConvertTo-Csv -NoTypeInformation'
      ),
      this.run(
        'Get-NetTCPConnection | Where-Object { $_.State -eq "Listen" } | Select-Object -First 30 LocalAddress,LocalPort,RemoteAddress,RemotePort,State,OwningProcess | ConvertTo-Csv -NoTypeInformation'
      ),
      this.run('Get-LocalUser | Select-Object -First 50 Name | ConvertTo-Csv -NoTypeInformation'),
      this.run(
        'Get-Service | Where-Object { $_.Status -eq "Running" } | Select-Object -First 40 Name | ConvertTo-Csv -NoTypeInformation'
      ),
    ]);

    const firewallProfiles = fw.ok ? this.parseFirewallProfiles(fw.stdout) : [];
    const allProfilesEnabled =
      firewallProfiles.length > 0 && firewallProfiles.every((p) => p.enabled);

    const processRows = this.parseCsvRows(procs.stdout).map((l) => {
      const [id, name] = l.split(',').map((c) => c.replace(/^"|"$/g, ''));
      return { pid: Number(id) || 0, name: name ?? 'unknown' };
    });

    const connectionRows = this.parseCsvRows(conns.stdout).map((l) => {
      const c = l.split(',').map((x) => x.replace(/^"|"$/g, ''));
      const localPort = Number(c[1]) || 0;
      return {
        localAddress: c[0] ?? '',
        localPort,
        remoteAddress: c[2] ?? '',
        remotePort: Number(c[3]) || 0,
        state: c[4] ?? '',
        owningProcess: c[5] ?? '',
        pid: Number(c[5]) || 0,
      };
    });

    const userNameCells = this.parseCsvRows(users.stdout).map((l) =>
      l.replace(/^"|"$/g, '')
    );
    const serviceNames = this.parseCsvRows(services.stdout).map((l) => l.replace(/^"|"$/g, ''));

    return {
      generatedAt,
      host,
      user,
      platform,
      firewall: {
        status: fw.ok ? (allProfilesEnabled ? 'OK' : 'WARNING') : 'UNKNOWN',
        profiles: firewallProfiles,
      },
      processes: {
        status: procs.ok ? 'OK' : 'UNKNOWN',
        top: processRows.slice(0, 10),
      },
      connections: {
        status: conns.ok ? 'OK' : 'UNKNOWN',
        connections: connectionRows,
      },
      users: { status: users.ok ? 'OK' : 'UNKNOWN', names: userNameCells },
      services: {
        status: services.ok ? 'OK' : 'UNKNOWN',
        running: serviceNames.slice(0, 20),
      },
      tools: [], // filled by the runtime with the enabled tool list
    };
  }

  async investigate(target: string, signal?: { limit?: number }): Promise<unknown> {
    const probe = target.replace(/[\\'"$]/g, '');
    const [ps, conns] = await Promise.all([
      this.run(
        `Get-Process | Where-Object { $_.ProcessName -like "*${probe}*" -or $_.Id -eq "${probe}" } | Select-Object Id,ProcessName,Path | ConvertTo-Csv -NoTypeInformation`
      ),
      this.run(
        `Get-NetTCPConnection | Where-Object { $_.State -eq "Listen" -and $_.LocalPort -eq "${probe}" } | Select-Object LocalPort,OwningProcess | ConvertTo-Csv -NoTypeInformation`
      ),
    ]);
    const limit = signal?.limit ?? 20;
    return {
      target,
      generatedAt: new Date().toISOString(),
      processes: this.parseCsvRows(ps.stdout).slice(0, limit),
      connections: this.parseCsvRows(conns.stdout).slice(0, limit),
    };
  }

  async pendingApprovals(): Promise<number> {
    const records = this.state.get<unknown[]>('approvals', []);
    return records.filter((r: any) => r?.status === 'PENDING').length;
  }

  addAlert(severity: SecurityAlert['severity'], source: string, message: string): SecurityAlert {
    const alerts = this.listAlerts();
    const alert: SecurityAlert = {
      id: `al_${Date.now().toString(36)}`,
      severity,
      source,
      message,
      at: new Date().toISOString(),
    };
    const updated = [alert, ...alerts].slice(0, 100);
    this.state.set(ALERTS_KEY, updated);
    this.logger.security(`${severity} ${source}: ${message}`);
    return alert;
  }

  listAlerts(limit?: number): SecurityAlert[] {
    const alerts = this.state.get<SecurityAlert[]>(ALERTS_KEY, []);
    return limit ? alerts.slice(0, limit) : alerts;
  }

  clearAlerts(): number {
    const count = this.state.get<SecurityAlert[]>(ALERTS_KEY, []).length;
    this.state.set(ALERTS_KEY, []);
    return count;
  }
}