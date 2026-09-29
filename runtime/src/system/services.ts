import { PowerShellService } from './powershell';
import { ServiceActionResult, ServiceRecord } from './types';

const SAFE_NAME = /^[a-zA-Z0-9._-]+$/;

/**
 * Real Windows service management for the local machine. list()/inspect() are
 * read-only; start()/stop()/restart() are mutating control actions that MUST
 * be gated by the risk/approval layer. Service names are validated because
 * they are interpolated into PowerShell.
 */
export class ServiceManager {
  constructor(private ps: PowerShellService) {}

  async list(limit = 200): Promise<ServiceRecord[]> {
    const rows = await this.ps.rows(
      `Get-Service | Select-Object -First ${Math.min(Math.max(1, Math.floor(limit)), 1000)} Name,DisplayName,Status,StartType | ConvertTo-Csv -NoTypeInformation`
    );
    return rows.map((r) => ({
      name: r[0] ?? '',
      displayName: r[1] ?? '',
      status: r[2] ?? 'Unknown',
      startType: r[3] ?? '',
    }));
  }

  async inspect(name: string): Promise<ServiceRecord | null> {
    if (!SAFE_NAME.test(name)) return null;
    const rows = await this.ps.rows(
      `Get-Service -Name '${name}' -ErrorAction SilentlyContinue | Select-Object Name,DisplayName,Status,StartType | ConvertTo-Csv -NoTypeInformation`
    );
    if (rows.length === 0) return null;
    const r = rows[0];
    const account = await this.ps.fields(
      `$s=Get-CimInstance Win32_Service -Filter "Name='${name}'"; "{0}" -f $s.StartName`
    );
    return {
      name: r[0] ?? name,
      displayName: r[1] ?? '',
      status: r[2] ?? 'Unknown',
      startType: r[3] ?? '',
      account: account?.[0] || undefined,
    };
  }

  async start(name: string): Promise<ServiceActionResult> {
    return this.control(name, 'START', 'Start-Service');
  }

  async stop(name: string): Promise<ServiceActionResult> {
    return this.control(name, 'STOP', 'Stop-Service');
  }

  async restart(name: string): Promise<ServiceActionResult> {
    return this.control(name, 'RESTART', 'Restart-Service');
  }

  private async control(name: string, action: ServiceActionResult['action'], cmdlet: string): Promise<ServiceActionResult> {
    if (!SAFE_NAME.test(name)) {
      return { name, action, ok: false, error: 'invalid service name' };
    }
    const out = await this.ps.run(`${cmdlet} -Name '${name}' -Force -ErrorAction Stop; Write-Output "OK"`, 30_000);
    if (!out.ok) {
      return { name, action, ok: false, error: out.stderr.split(/\r?\n/)[0] || 'operation failed' };
    }
    const record = await this.inspect(name);
    return { name, action, ok: true, status: record?.status };
  }
}