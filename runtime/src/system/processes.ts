import { PowerShellService, num } from './powershell';
import { ProcessRecord } from './types';

/**
 * Real process inspection for the local machine. list()/inspect()/query() are
 * read-only and can run at any time; stop() is a mutating control action that
 * MUST be gated by the risk/approval layer before it is called. BY AI never
 * kills arbitrary processes on its own — the summary earlier confirmed every
 * kill goes through explicit authorization.
 */
export class ProcessService {
  constructor(private ps: PowerShellService) {}

  async list(limit = 60): Promise<ProcessRecord[]> {
    const rows = await this.ps.rows(
      `Get-Process | Sort-Object WS -Descending | Select-Object -First ${clip(limit, 500)} Id,ProcessName,CPU,WS,Path | ConvertTo-Csv -NoTypeInformation`
    );
    return rows.map((r) => ({
      pid: Number(r[0]) || 0,
      name: r[1] ?? 'unknown',
      cpuSeconds: num(r[2]),
      memoryMB: Number(r[3]) ? Math.round(Number(r[3]) / 1024 / 1024) : undefined,
      path: r[4] ?? undefined,
    }));
  }

  async query(nameOrPid: string): Promise<ProcessRecord[]> {
    const raw = nameOrPid.trim();
    if (!/^[a-zA-Z0-9._:\\-]+$/.test(raw)) return [];
    const filter = /^\d+$/.test(raw) ? `Id -eq ${raw}` : `ProcessName -like "*${raw}*"`;
    const rows = await this.ps.rows(
      `Get-Process | Where-Object { ${filter} } | Select-Object -First 50 Id,ProcessName,CPU,WS,Path,StartTime | ConvertTo-Csv -NoTypeInformation`
    );
    return rows.map((r) => ({
      pid: Number(r[0]) || 0,
      name: r[1] ?? 'unknown',
      cpuSeconds: num(r[2]),
      memoryMB: Number(r[3]) ? Math.round(Number(r[3]) / 1024 / 1024) : undefined,
      path: r[4] ?? undefined,
      startedAt: r[5] !== '' && r[5] ? new Date(r[5]).toISOString() : undefined,
    }));
  }

  async inspect(pid: number): Promise<ProcessRecord | null> {
    const rows = await this.ps.rows(
      `Get-Process -Id ${pid} -ErrorAction SilentlyContinue | Select-Object Id,ProcessName,CPU,WS,Path,StartTime | ConvertTo-Csv -NoTypeInformation`
    );
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      pid: Number(r[0]) || pid,
      name: r[1] ?? 'unknown',
      cpuSeconds: num(r[2]),
      memoryMB: Number(r[3]) ? Math.round(Number(r[3]) / 1024 / 1024) : undefined,
      path: r[4] ?? undefined,
      startedAt: r[5] !== '' && r[5] ? new Date(r[5]).toISOString() : undefined,
    };
  }

  async stop(pid: number): Promise<{ ok: boolean; error?: string }> {
    const out = await this.ps.run(
      `Stop-Process -Id ${pid} -Force -ErrorAction Stop; Write-Output "STOPPED"`,
      10_000
    );
    return { ok: out.ok, error: out.ok ? undefined : out.stderr || 'process could not be stopped' };
  }
}

function clip(value: number, max: number): number {
  return Math.min(Math.max(1, Math.floor(value)), max);
}