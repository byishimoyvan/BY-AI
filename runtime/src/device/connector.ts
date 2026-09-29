export interface DeviceHealth {
  ok: boolean;
  latencyMs?: number;
  message: string;
}

export interface RemoteExecRequest {
  command: string;
  cwd?: string;
  timeoutMs?: number;
}

export interface RemoteExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  truncated: boolean;
  timedOut: boolean;
  requestedCwd: string | null;
}

export interface RemoteFileEntry {
  name: string;
  path: string;
  type: 'file' | 'dir' | 'other';
  sizeBytes?: number;
  modifiedAt?: string;
}

export interface RemoteFileContent {
  path: string;
  sizeBytes: number;
  content: string;
  truncated: boolean;
}

export interface RemoteFileWriteResult {
  path: string;
  ok: boolean;
  error?: string;
}

export type ConnectorAction =
  | 'info'
  | 'health'
  | 'exec'
  | 'files.list'
  | 'files.read'
  | 'files.write'
  | 'files.delete';

/**
 * The narrow seam between BY AI and an authorized device. A connector is where
 * the real transport lives (local executor, mock lab, HTTP agent, ...). BY AI
 * never talks to a device directly — every action goes through this interface,
 * which makes the permission/approval/audit layers apply identically to every
 * device type. Connectors themselves never decide permissions.
 */
export interface DeviceConnector {
  kind: string;
  supports(action: ConnectorAction): boolean;
  health(): Promise<DeviceHealth>;
  systemInfo(): Promise<unknown>;
  exec(request: RemoteExecRequest): Promise<RemoteExecResult>;
  listFiles(path: string): Promise<RemoteFileEntry[]>;
  readFile(path: string, maxBytes?: number): Promise<RemoteFileContent>;
  writeFile(path: string, content: string): Promise<RemoteFileWriteResult>;
  deleteFile(path: string): Promise<{ path: string; ok: boolean; error?: string }>;
}

export type DeviceConnectorMap = Map<string, DeviceConnector>;