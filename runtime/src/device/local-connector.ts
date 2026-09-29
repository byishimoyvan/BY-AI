import fs from 'fs';
import os from 'os';
import path from 'path';
import { ShellExecutor } from '@by-ai-lab/executor';
import { WorkspacePolicy } from '@by-ai-lab/security';
import {
  DeviceConnector,
  DeviceHealth,
  RemoteExecRequest,
  RemoteExecResult,
  RemoteFileContent,
  RemoteFileEntry,
  RemoteFileWriteResult,
} from './connector';

/**
 * Connector for the local PC (MY COMPUTER). Every file operation is confined
 * to the authorized workspace by WorkspacePolicy, and every command runs
 * through the same controlled shell executor used by the terminal. This is the
 * "real local control" seam of Phase 8.
 */
export class LocalDeviceConnector implements DeviceConnector {
  readonly kind = 'local';

  constructor(
    private executor: ShellExecutor,
    private workspaceRoot: string
  ) {}

  supports(): boolean {
    return true;
  }

  async health(): Promise<DeviceHealth> {
    return { ok: true, latencyMs: 0, message: 'local device reachable' };
  }

  async systemInfo(): Promise<unknown> {
    return {
      source: 'local',
      os: `${os.type()} ${os.release()}`,
      arch: os.arch(),
      hostname: os.hostname(),
      user: os.userInfo().username,
      node: process.version,
      shell: this.executor.kind,
    };
  }

  async exec(request: RemoteExecRequest): Promise<RemoteExecResult> {
    const cwd = request.cwd
      ? this.assertWorkspace(request.cwd)
      : this.workspaceRoot;
    const started = Date.now();
    try {
      const result = await this.executor.execute({
        command: request.command,
        cwd,
        timeoutMs: request.timeoutMs,
      });
      return {
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        durationMs: result.durationMs || Date.now() - started,
        truncated: result.truncated,
        timedOut: result.timedOut,
        requestedCwd: cwd,
      };
    } catch (err) {
      return {
        stdout: '',
        stderr: err instanceof Error ? err.message : String(err),
        exitCode: 1,
        durationMs: Date.now() - started,
        truncated: false,
        timedOut: false,
        requestedCwd: cwd,
      };
    }
  }

  async listFiles(target: string): Promise<RemoteFileEntry[]> {
    const resolved = this.resolve(target);
    const dirents = fs.readdirSync(resolved, { withFileTypes: true });
    return dirents.map((d) => {
      const full = path.join(resolved, d.name);
      let sizeBytes: number | undefined;
      let modifiedAt: string | undefined;
      try {
        const stat = fs.statSync(full);
        sizeBytes = stat.size;
        modifiedAt = new Date(stat.mtimeMs).toISOString();
      } catch {
        // ignore stat failures
      }
      return {
        name: d.name,
        path: full,
        type: d.isDirectory() ? 'dir' : d.isFile() ? 'file' : 'other',
        sizeBytes,
        modifiedAt,
      };
    });
  }

  async readFile(target: string, maxBytes = 1_000_000): Promise<RemoteFileContent> {
    const resolved = this.resolve(target);
    const stat = fs.statSync(resolved);
    const truncated = stat.size > maxBytes;
    const handle = fs.openSync(resolved, 'r');
    try {
      const buffer = Buffer.alloc(truncated ? maxBytes : stat.size);
      const read = fs.readSync(handle, buffer, 0, buffer.length, 0);
      return {
        path: resolved,
        sizeBytes: stat.size,
        content: buffer.slice(0, read).toString('utf-8'),
        truncated,
      };
    } finally {
      fs.closeSync(handle);
    }
  }

  async writeFile(target: string, content: string): Promise<RemoteFileWriteResult> {
    try {
      const resolved = this.resolve(target);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, content, 'utf-8');
      return { path: resolved, ok: true };
    } catch (err) {
      return { path: target, ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async deleteFile(target: string): Promise<{ path: string; ok: boolean; error?: string }> {
    try {
      const resolved = this.resolve(target);
      fs.unlinkSync(resolved);
      return { path: resolved, ok: true };
    } catch (err) {
      return { path: target, ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  private resolve(target: string): string {
    const policy = new WorkspacePolicy(this.workspaceRoot);
    const resolved = path.resolve(this.workspaceRoot, target);
    return policy.assertAuthorized(resolved, [this.workspaceRoot]);
  }

  private assertWorkspace(target: string): string {
    const policy = new WorkspacePolicy(this.workspaceRoot);
    return policy.assertAuthorized(target, [this.workspaceRoot]);
  }
}