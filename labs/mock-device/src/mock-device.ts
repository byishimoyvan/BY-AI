import { DeviceConnector, ConnectorAction, RemoteExecResult, RemoteFileEntry, RemoteFileContent, RemoteFileWriteResult, DeviceHealth } from '@by-ai-lab/runtime';

/**
 * MOCK LAB DEVICE — a demo/example connector. DEMO ONLY.
 *
 * This connector SIMULATES a remote device: it does not talk to any real
 * network, execute anything on a remote host, or touch the local machine
 * beyond holding a few strings in memory. It exists so the full Phase 8
 * permission / approval / audit / files pipeline can be exercised end-to-end
 * without a real agent on a second machine.
 *
 * It is ALWAYS clearly labeled MOCK: device kind is 'mock', every exec output
 * is prefixed [MOCK], and `doctor`/`status` show it as a simulated device.
 */
export class MockDeviceConnector implements DeviceConnector {
  readonly kind = 'mock';
  readonly demo = true;

  private files = new Map<string, string>([
    ['README.txt', 'You are connected to the MOCK LAB DEVICE.\nThis is simulated data for BY AI Phase 8 demonstration purposes only.\n'],
    ['status.txt', 'MOCK device online. Nothing here is real.'],
  ]);

  constructor(private deviceId = 'mock-pc') {}

  supports(_action: ConnectorAction): boolean {
    return true;
  }

  async health(): Promise<DeviceHealth> {
    return { ok: true, latencyMs: 1, message: 'Mock transport healthy (simulated).' };
  }

  async systemInfo(): Promise<unknown> {
    return {
      demo: true,
      hostname: `${this.deviceId}.mock`,
      os: 'MockOS 1.0 (simulated)',
      message: 'Simulated device. Not a real machine.',
    };
  }

  async exec(request: { command: string; cwd?: string; timeoutMs?: number }): Promise<RemoteExecResult> {
    const command = request.command ?? '';
    const out =
      /get-process|lorem|cpu|mem|uptime|hostname/i.test(command)
        ? `[MOCK:${this.deviceId}] PROCESS LIST\n  Name                Id   CPU(s)  Mem(MB)\n  mock-shell         1234    1.2       88\n  mock-worker        8080    0.4       22`
        : `[MOCK:${this.deviceId}] simulated output for: ${command}`;
    return {
      stdout: out,
      stderr: '',
      exitCode: 0,
      durationMs: 2,
      truncated: false,
      timedOut: false,
      requestedCwd: request.cwd ?? null,
    };
  }

  async listFiles(path: string): Promise<RemoteFileEntry[]> {
    const entries: RemoteFileEntry[] = [];
    for (const [name, content] of this.files) {
      if (path === '/' || path === '' || path === 'mock-pc' || path.endsWith(name.split('.')[0])) {
        entries.push({ name, path: `${path}/${name}`, type: 'file', sizeBytes: content.length, modifiedAt: new Date().toISOString() });
      }
    }
    if (entries.length === 0) entries.push({ name: '(empty directory)', path, type: 'dir' });
    return entries;
  }

  async readFile(path: string, _maxBytes?: number): Promise<RemoteFileContent> {
    const name = path.split('/').pop() ?? 'README.txt';
    const content = this.files.get(name) ?? `[MOCK] no such file: ${path}`;
    return { path, sizeBytes: content.length, content, truncated: false };
  }

  async writeFile(path: string, content: string): Promise<RemoteFileWriteResult> {
    const name = path.split('/').pop() ?? `mock_${Date.now()}.txt`;
    this.files.set(name, content);
    return { path, ok: true };
  }

  async deleteFile(path: string): Promise<{ path: string; ok: boolean; error?: string }> {
    const name = path.split('/').pop() ?? '';
    return this.files.delete(name) ? { path, ok: true } : { path, ok: false, error: 'not found' };
  }
}