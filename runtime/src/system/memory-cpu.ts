import { PowerShellService, num } from './powershell';
import { CpuInfo, MemoryInfo } from './types';

/** Real CPU information (name/cores/load) from Win32. */
export class CpuService {
  constructor(private ps: PowerShellService) {}

  async info(): Promise<CpuInfo> {
    const fields = await this.ps.fields(
      '$p=Get-CimInstance Win32_Processor; "{0}|{1}|{2}|{3}" -f $p.Name,$p.NumberOfCores,$p.NumberOfLogicalProcessors,$p.LoadPercentage'
    );
    const sample = await this.ps.fields(
      `$c=(Get-Counter '\\Processor(_Total)\\% Processor Time' -ErrorAction SilentlyContinue).CounterSamples[0].CookedValue; "{0}" -f $c`,
      '|',
      5_000
    );
    return {
      name: fields?.[0] || 'unknown',
      cores: num(fields?.[1]),
      logicalProcessors: num(fields?.[2]),
      loadPercent: fields?.[3] !== undefined ? num(fields[3]) : undefined,
      usageSample: num(sample?.[0]),
    };
  }
}

/** Real physical+virtual memory usage from Win32. */
export class MemoryService {
  constructor(private ps: PowerShellService) {}

  async usage(): Promise<MemoryInfo> {
    const fields = await this.ps.fields(
      '$os=Get-CimInstance Win32_OperatingSystem; "{0}|{1}|{2}|{3}" -f $os.TotalVisibleMemorySize,$os.FreePhysicalMemory,$os.TotalVirtualMemorySize,$os.FreeVirtualMemory'
    );
    const totalMB = num(fields?.[0]);
    const freeMB = num(fields?.[1]);
    const totalVirtualMB = num(fields?.[2]);
    const freeVirtualMB = num(fields?.[3]);
    const usedMB = totalMB !== undefined && freeMB !== undefined ? totalMB - freeMB : undefined;
    return {
      totalMB: totalMB ?? 0,
      usedMB: usedMB ?? 0,
      freeMB: freeMB ?? 0,
      usedPercent: totalMB ? Math.round(((usedMB ?? 0) / totalMB) * 100) : 0,
      totalVirtualMB,
      freeVirtualMB,
    };
  }
}