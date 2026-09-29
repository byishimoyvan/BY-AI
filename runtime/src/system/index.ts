import { ShellExecutor } from '@by-ai-lab/executor';
import { PowerShellService } from './powershell';
import { SystemInfoService } from './system-info';
import { ProcessService } from './processes';
import { ServiceManager } from './services';
import { DiskService } from './disks';
import { CpuService, MemoryService } from './memory-cpu';
import { NetworkInfoService } from './network-info';
import { EnvironmentService } from './environment';
import { WindowsService } from './windows';

export interface SystemServicesOptions {
  executor: ShellExecutor;
  workspaceRoot: string;
  shell: string;
  defaultTimeoutMs?: number;
  checkByHomiePort?: (port: number) => Promise<boolean>;
}

/**
 * Local PC control: read-only system services backed by real PowerShell
 * queries, all routed through the controlled shell executor. Mutating control
 * actions (process stop, service start/stop, power) are kept inside the same
 * services but are only reachable through the risk/approval layer.
 */
export class SystemServices {
  readonly ps: PowerShellService;
  readonly info: SystemInfoService;
  readonly processes: ProcessService;
  readonly services: ServiceManager;
  readonly disks: DiskService;
  readonly cpu: CpuService;
  readonly memory: MemoryService;
  readonly network: NetworkInfoService;
  readonly environment: EnvironmentService;
  readonly windows: WindowsService;

  constructor(opts: SystemServicesOptions) {
    this.ps = new PowerShellService(opts.executor, opts.workspaceRoot, opts.defaultTimeoutMs);
    this.info = new SystemInfoService(this.ps);
    this.processes = new ProcessService(this.ps);
    this.services = new ServiceManager(this.ps);
    this.disks = new DiskService(this.ps);
    this.cpu = new CpuService(this.ps);
    this.memory = new MemoryService(this.ps);
    this.network = new NetworkInfoService(this.ps, opts.checkByHomiePort ?? (async (port) => port === 3000));
    this.environment = new EnvironmentService(opts.shell);
    this.windows = new WindowsService(this.ps);
  }

  /** Combined read-only resources snapshot for `byai system resources`. */
  async resources() {
    const [cpu, memory, disks, osInfo] = await Promise.all([
      this.cpu.info(),
      this.memory.usage(),
      this.disks.list(),
      this.info.info(),
    ]);
    return { generatedAt: new Date().toISOString(), os: osInfo, cpu, memory, disks };
  }
}

export * from './types';
export { PowerShellService, parseCsv } from './powershell';