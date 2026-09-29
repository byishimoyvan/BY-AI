export interface OsInfo {
  os: string;
  version: string;
  arch: string;
  hostname: string;
  user: string;
  bootTime?: string;
  uptimeSeconds?: number;
  timeZone?: string;
  manufacturer?: string;
  model?: string;
  physicalMemoryGB?: number;
  cpuName?: string;
  isWindows: boolean;
}

export interface ProcessRecord {
  pid: number;
  name: string;
  cpuSeconds?: number;
  memoryMB?: number;
  path?: string;
  sessionName?: string;
  startedAt?: string;
}

export interface ServiceRecord {
  name: string;
  displayName: string;
  status: string;
  startType: string;
  account?: string;
}

export interface ServiceActionResult {
  name: string;
  action: 'START' | 'STOP' | 'RESTART';
  ok: boolean;
  status?: string;
  error?: string;
}

export interface DiskInfo {
  name: string;
  type: string;
  fileSystem: string;
  sizeGB?: number;
  usedGB?: number;
  freeGB?: number;
  health: string;
}

export interface CpuInfo {
  name: string;
  cores?: number;
  logicalProcessors?: number;
  loadPercent?: number;
  usageSample?: number;
}

export interface MemoryInfo {
  totalMB: number;
  usedMB: number;
  freeMB: number;
  usedPercent: number;
  totalVirtualMB?: number;
  freeVirtualMB?: number;
}

export interface NetworkInterfaceInfo {
  name: string;
  status: string;
  interfaceType: string;
  mac: string;
  ipv4: string[];
  ipv6: string[];
  speedMbps?: number;
}

export interface NetworkConnection {
  localAddress: string;
  localPort: number;
  remoteAddress: string;
  remotePort: number;
  state: string;
  pid: number;
  processName?: string;
}

export interface ListeningPort {
  port: number;
  address: string;
  pid: number;
  processName?: string;
  byHomie?: boolean;
}

export interface PingResult {
  host: string;
  ok: boolean;
  resolved?: string;
  sent: number;
  received: number;
  lossPercent: number;
  roundTripMs?: number;
  error?: string;
}

export interface EnvVarView {
  key: string;
  value: string;
  sensitive: boolean;
}

export interface EnvironmentInfo {
  platform: string;
  release: string;
  arch: string;
  hostname: string;
  user: string;
  cwd: string;
  shell: string;
  pid: number;
  nodeVersion: string;
  pathList: string[];
  vars: EnvVarView[];
}

export interface WindowsFirewallProfile {
  name: string;
  enabled: boolean;
  defaultInboundAction?: string;
  defaultOutboundAction?: string;
}

export interface WindowsSecurityInfo {
  antivirus: string;
  firewall: string;
  installedHotfixes: number;
  partOfDomain: string;
}