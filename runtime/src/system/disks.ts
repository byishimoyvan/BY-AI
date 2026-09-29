import { PowerShellService } from './powershell';
import { DiskInfo } from './types';

const DRIVE_TYPES: Record<string, string> = {
  '1': 'No root directory',
  '2': 'Removable',
  '3': 'Fixed',
  '4': 'Network',
  '5': 'CD-ROM',
  '6': 'RAM disk',
};

/**
 * Real disk/volume information. read-only; only ever queried, never modified.
 */
export class DiskService {
  constructor(private ps: PowerShellService) {}

  async list(): Promise<DiskInfo[]> {
    const [rows, healthRows] = await Promise.all([
      this.ps.rows(
        `Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,DriveType,FileSystem,Size,FreeSpace | ConvertTo-Csv -NoTypeInformation`
      ),
      this.ps.rows(
        `Get-PhysicalDisk -ErrorAction SilentlyContinue | Select-Object FriendlyName,HealthStatus | ConvertTo-Csv -NoTypeInformation`
      ),
    ]);

    const health = new Map<string, string>();
    for (const h of healthRows) {
      const key = (h[0] ?? '').toLowerCase();
      if (key) health.set(key, h[1] ?? 'Unknown');
    }

    return rows.map((r) => {
      const name = r[0] ?? '';
      const sizeBytes = (parseFloat(r[3]) || 0);
      const freeBytes = (parseFloat(r[4]) || 0);
      const usedBytes = sizeBytes - freeBytes;
      const toGb = (b: number) => (b > 0 ? Math.round((b / 1024 ** 3) * 10) / 10 : undefined);
      return {
        name,
        type: DRIVE_TYPES[r[1]] ?? r[1] ?? 'Unknown',
        fileSystem: r[2] ?? 'Unknown',
        sizeGB: toGb(sizeBytes),
        usedGB: toGb(usedBytes),
        freeGB: toGb(freeBytes),
        health: health.get(name.toLowerCase()) ?? 'Unknown',
      };
    });
  }
}