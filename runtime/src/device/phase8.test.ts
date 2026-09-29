import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { MemoryApprovalService } from '@by-ai-lab/security';
import { StateStore } from '../state';
import { ActivityAuditLog } from '../audit';
import { RiskAssessment } from './risk';
import { DeviceRegistry } from './device-registry';
import { DeviceConnector } from './connector';
import { RemoteCommandService, RemoteFileService } from './remote-services';
import { RemoteAssistManager } from './remote-assist';
import { NetworkInfoService } from '../system/network-info';
import { PowerShellService } from '../system/powershell';
import { RuntimeLogger } from '../logging';

function tmp(dir: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), dir));
}

function logger(root: string): RuntimeLogger {
  return new RuntimeLogger(path.join(root, 'logs'), { maxLogSize: 1024 * 1024, maxLogFiles: 2, retentionDays: 1 });
}

function harness() {
  const root = tmp('byai-phase8-');
  const state = new StateStore(path.join(root, 'state.json'));
  const audit = new ActivityAuditLog({ maxEntries: 500 }, state);
  const registry = new DeviceRegistry({ userId: 'test-user', audit, state });
  const approvals = new MemoryApprovalService();
  const risk = new RiskAssessment();
  const connectors = new Map<string, DeviceConnector>();
  connectors.set('local-computer', new FakeConnector());
  const remote = new RemoteCommandService({
    registry,
    connectors,
    approval: approvals,
    risk,
    audit,
    logger: logger(root),
    userId: 'test-user',
    shellKind: 'powershell',
  });
  const remoteFiles = new RemoteFileService({
    registry,
    connectors,
    approval: approvals,
    risk,
    audit,
    logger: logger(root),
    userId: 'test-user',
  });
  return { state, audit, registry, approvals, risk, connectors, remote, remoteFiles };
}

class FakeConnector implements DeviceConnector {
  readonly kind = 'mock';
  readonly demo = true;
  execCalls: Array<{ command: string; cwd?: string }> = [];
  private files = new Map<string, string>([['README.txt', 'hello from mock']]);

  supports(): boolean {
    return true;
  }

  async health() {
    return { ok: true, latencyMs: 1, message: 'fake healthy' };
  }

  async systemInfo() {
    return { hostname: 'fake.mock', demo: true };
  }

  async exec(req: { command: string; cwd?: string; timeoutMs?: number }) {
    this.execCalls.push({ command: req.command, cwd: req.cwd });
    return {
      stdout: `[MOCK:${this.kind}] ${req.command}`,
      stderr: '',
      exitCode: 0,
      durationMs: 1,
      truncated: false,
      timedOut: false,
      requestedCwd: req.cwd ?? null,
    };
  }

  async listFiles(p: string) {
    return [...this.files.entries()].map(([name, content]) => ({ name, path: `${p}/${name}`, type: 'file' as const, sizeBytes: content.length }));
  }

  async readFile(p: string) {
    const content = this.files.get(p.split('/').pop() ?? '') ?? '';
    return { path: p, sizeBytes: content.length, content, truncated: false };
  }

  async writeFile(p: string, content: string) {
    this.files.set(p.split('/').pop() ?? '', content);
    return { path: p, ok: true };
  }

  async deleteFile(p: string) {
    const name = p.split('/').pop() ?? '';
    return this.files.delete(name) ? { path: p, ok: true } : { path: p, ok: false, error: 'not found' };
  }
}

describe('Risk policy (Phase 8)', () => {
  const risk = new RiskAssessment();

  it('maps read-only inspections to SAFE', () => {
    for (const [d, a] of [
      ['PROCESS', 'list'],
      ['PROCESS', 'inspect'],
      ['SERVICE', 'list'],
      ['SYSTEM', 'info'],
      ['SYSTEM', 'resources'],
      ['NETWORK', 'info'],
      ['NETWORK', 'interfaces'],
      ['NETWORK', 'ports'],
      ['NETWORK', 'connections'],
      ['DEVICE', 'list'],
      ['SECURITY', 'scan'],
      ['FILES', 'read'],
    ] as Array<[never, string]>) {
      expect(risk.assess(d, a).risk).toBe('SAFE');
    }
  });

  it('flags mutating control actions as approval-required', () => {
    for (const [d, a] of [
      ['PROCESS', 'stop'],
      ['SERVICE', 'start'],
      ['SERVICE', 'stop'],
      ['SERVICE', 'restart'],
      ['DEVICE', 'discover'],
      ['DEVICE', 'pair'],
      ['DEVICE', 'authorize'],
      ['DEVICE', 'revoke'],
      ['REMOTE', 'exec'],
    ] as Array<[never, string]>) {
      const decision = risk.assess(d, a);
      expect(risk.requiresApproval(decision.risk)).toBe(true);
    }
  });

  it('treats shutdown/restart and remote delete as CRITICAL', () => {
    for (const [d, a] of [
      ['SYSTEM', 'shutdown'],
      ['SYSTEM', 'restart'],
      ['REMOTE', 'files.delete'],
    ] as Array<[never, string]>) {
      expect(risk.assess(d, a).risk).toBe('CRITICAL');
    }
  });

  it('blocks scanning, firewall disable, credential access and unknown actions', () => {
    expect(risk.assess('NETWORK', 'scan').risk).toBe('BLOCKED');
    expect(risk.assess('SECURITY', 'firewallDisable').risk).toBe('BLOCKED');
    expect(risk.assess('SECURITY', 'accountCreate').risk).toBe('BLOCKED');
    expect(risk.assess('SECURITY', 'credentialAccess').risk).toBe('BLOCKED');
    expect(risk.assess('SYSTEM', 'notAPolicy').risk).toBe('BLOCKED');
  });

  it('never classifies surveillance as anything but CRITICAL', () => {
    for (const a of ['screenCapture', 'audio', 'camera']) {
      expect(risk.assess('REMOTE', a).risk).toBe('CRITICAL');
    }
  });
});

describe('Device registry lifecycle (Phase 8)', () => {
  let h: ReturnType<typeof harness>;
  let id: string;

  beforeEach(() => {
    h = harness();
  });

  it('walks DISCOVERED -> PAIRED -> AUTHORIZED and revokes', () => {
    const d = h.registry.discover({ name: 'lab-pc', host: '192.168.1.20', kind: 'remote', notes: 'test' });
    id = d.id;
    expect(d.state).toBe('DISCOVERED');
    expect(d.capabilities).toEqual([]);

    expect(h.registry.pair(id).state).toBe('PENDING_AUTHORIZATION');

    // discovery is not authorization: authorize requires a prior pair
    const other = h.registry.discover({ name: 'lab-pc-b', host: '10.0.0.7' });
    expect(() => h.registry.authorize(other.id)).toThrowError(expect.objectContaining({ code: 'DEVICE_NOT_PAIRED' }));

    const authorized = h.registry.authorize(id, { capabilities: ['TERMINAL_EXECUTE'] });
    expect(authorized.state).toBe('AUTHORIZED');
    expect(authorized.capabilities).toContain('SYSTEM_INFO');
    expect(authorized.capabilities).toContain('TERMINAL_EXECUTE');
    expect(authorized.authorizationVersion).toBe(1);

    h.registry.assertExecutable(id, 'TERMINAL_EXECUTE');

    h.registry.revoke(id, 'no longer needed');
    expect(h.registry.get(id).state).toBe('REVOKED');
    expect(() => h.registry.assertExecutable(id, 'TERMINAL_EXECUTE')).toThrowError(expect.objectContaining({ code: 'DEVICE_NOT_AUTHORIZED' }));
  });

  it('blocks duplicate discovery in the same environment', () => {
    h.registry.discover({ name: 'dup-a', host: '10.1.1.1' });
    expect(() => h.registry.discover({ name: 'dup-b', host: '10.1.1.1' })).toThrowError(
      expect.objectContaining({ code: 'DEVICE_EXISTS' })
    );
  });

  it('never grants sensitive capabilities by default', () => {
    const d = h.registry.discover({ name: 'sensitive', host: '10.9.9.9' });
    h.registry.pair(d.id);
    const authorized = h.registry.authorize(d.id);
    expect(authorized.capabilities).not.toContain('SCREEN_CAPTURE');
    expect(authorized.capabilities).not.toContain('AUDIO');
    expect(authorized.capabilities).not.toContain('CAMERA');
  });

  it('allows a REVOKED device to be re-paired and authorized again', () => {
    const d = h.registry.discover({ name: 'comeback', host: '10.2.2.2' });
    const paired = h.registry.pair(d.id);
    h.registry.authorize(paired.id);
    h.registry.revoke(paired.id, 'temp');
    expect(h.registry.pair(paired.id).state).toBe('PENDING_AUTHORIZATION');
    expect(h.registry.authorize(paired.id).state).toBe('AUTHORIZED');
  });

  it('BLOCKED devices are terminal and cannot be paired', () => {
    const d = h.registry.discover({ name: 'bad', host: '10.3.3.3' });
    h.registry.block(d.id, 'policy hit');
    expect(() => h.registry.pair(d.id)).toThrowError(expect.objectContaining({ code: 'DEVICE_BLOCKED' }));
  });

  it('records lifecycle events in the redacted audit log', () => {
    const d = h.registry.discover({ name: 'audited', host: '10.4.4.4' });
    const actions = h.audit.list(50).map((e) => e.action);
    expect(actions).toContain('DEVICE_DISCOVERED');
    h.registry.pair(d.id);
    h.registry.authorize(d.id);
    const later = h.audit.list(50).map((e) => e.action);
    expect(later).toContain('DEVICE_PAIR');
    expect(later).toContain('DEVICE_AUTHORIZED');
  });
});

describe('Remote command execution (Phase 8)', () => {
  let h: ReturnType<typeof harness>;
  let deviceId: string;
  const connector = () => h.connectors.get(deviceId) as FakeConnector;

  beforeEach(() => {
    h = harness();
    const d = h.registry.discover({ name: 'remote-1', host: '10.5.5.5', kind: 'remote' });
    deviceId = d.id;
    h.registry.pair(deviceId);
    h.registry.authorize(deviceId, { capabilities: ['TERMINAL_EXECUTE', 'FILES_READ', 'FILES_WRITE'] });
    h.connectors.set(deviceId, new FakeConnector());
  });

  it('refuses execution on a device that was never authorized', async () => {
    const unknown = h.registry.discover({ name: 'not-authorized', host: '10.6.6.6' });
    await expect(
      h.remote.execute(unknown.id, { command: 'dir' }, async () => true)
    ).rejects.toThrowError(expect.objectContaining({ code: 'DEVICE_NOT_AUTHORIZED' }));
    expect(h.connectors.get(unknown.id)).toBeUndefined();
  });

  it('blocks BLOCKED commands without touching the connector', async () => {
    const outcome = await h.remote.execute(
      deviceId,
      { command: 'Remove-Item -Recurse -Force C:\\x' },
      async () => true
    );
    expect(outcome.blocked).toBe(true);
    expect(outcome.ok).toBe(false);
    expect(connector().execCalls).toEqual([]);
    expect(h.audit.list(10)[0].result).toBe('BLOCKED');
  });

  it('auto-runs SAFE commands on the local computer without an approval roundtrip', async () => {
    const outcome = await h.remote.execute('local-computer', { command: 'git status' }, async () => false);
    expect(outcome.approved).toBe(true);
    expect(outcome.ok).toBe(true);
    expect(connector().execCalls.length).toBe(0); // local connector executes, not the mock
  });

  it('runs an approved command on an authorized device and audits it', async () => {
    const outcome = await h.remote.execute(deviceId, { command: 'get-process' }, async () => true);
    expect(outcome.approved).toBe(true);
    expect(outcome.ok).toBe(true);
    expect(outcome.result?.stdout).toContain('[MOCK');
    expect(connector().execCalls.map((c) => c.command)).toContain('get-process');
    const entry = h.audit.list(10)[0];
    expect(entry.action).toBe('REMOTE.exec');
    expect(entry.approval).toBe('APPROVED');
    expect(entry.result).toBe('SUCCESS');
  });

  it('does not run a rejected command and records a REJECTED audit entry', async () => {
    const outcome = await h.remote.execute(deviceId, { command: 'get-process' }, async () => false);
    expect(outcome.approved).toBe(false);
    expect(outcome.ok).toBe(false);
    expect(connector().execCalls).toEqual([]);
    const entry = h.audit.list(10)[0];
    expect(entry.approval).toBe('REJECTED');
    expect(entry.result).toBe('REJECTED');
  });

  it('allows read-only file listing (FILES_READ) once authorized', async () => {
    const outcome = await h.remoteFiles.list(deviceId, '/');
    expect(outcome.ok).toBe(true);
    expect((outcome.data as Array<{ name: string }>).map((e) => e.name)).toContain('README.txt');
  });

  it('requires approval for a file write and honors rejection', async () => {
    const rejected = await h.remoteFiles.write(deviceId, '/secret.txt', 'x', async () => false);
    expect(rejected.ok).toBe(false);
    const accepted = await h.remoteFiles.write(deviceId, '/x.txt', 'y', async () => true);
    expect(accepted.ok).toBe(true);
  });

  it('requires an authorized device before ANY remote action', async () => {
    const fresh = h.registry.discover({ name: 'pending-only', host: '10.7.7.7' });
    h.registry.pair(fresh.id); // never authorized
    await expect(h.remoteFiles.read(fresh.id, '/')).rejects.toThrowError(
      expect.objectContaining({ code: 'DEVICE_NOT_AUTHORIZED' })
    );
  });
});

describe('Remote assist sessions (Phase 8)', () => {
  it('runs the REQUESTED -> APPROVED -> ACTIVE -> ENDED lifecycle', () => {
    const root = tmp('byai-assist-');
    const state = new StateStore(path.join(root, 'state.json'));
    const audit = new ActivityAuditLog({ maxEntries: 500 }, state);
    const registry = new DeviceRegistry({ userId: 'u', audit, state });
    const assist = new RemoteAssistManager({ state, audit, registry, userId: 'u', ttlMs: 60_000 });
    const d = registry.discover({ name: 'phone', host: '10.8.8.8' });
    registry.pair(d.id);
    registry.authorize(d.id);
    const session = assist.request(d.id);
    expect(session.status).toBe('REQUESTED');
    expect(() => assist.start(session.id)).toThrowError(expect.objectContaining({ code: 'SESSION_BAD_STATE' }));
    expect(assist.approve(session.id).status).toBe('APPROVED');
    expect(assist.start(session.id).status).toBe('ACTIVE');
    expect(assist.end(session.id).status).toBe('ENDED');
  });

  it('refuses sessions on unauthorized devices', () => {
    const root = tmp('byai-assist-');
    const state = new StateStore(path.join(root, 'state.json'));
    const audit = new ActivityAuditLog({ maxEntries: 500 }, state);
    const registry = new DeviceRegistry({ userId: 'u', audit, state });
    const assist = new RemoteAssistManager({ state, audit, registry, userId: 'u' });
    const d = registry.discover({ name: 'unauthed', host: '10.8.8.9' });
    expect(() => assist.request(d.id)).toThrowError(expect.objectContaining({ code: 'DEVICE_NOT_AUTHORIZED' }));
  });
});

describe('Audit redaction (Phase 8)', () => {
  it('redacts secrets before storage', () => {
    const root = tmp('byai-audit-');
    const state = new StateStore(path.join(root, 'state.json'));
    const audit = new ActivityAuditLog({ maxEntries: 500 }, state);
    audit.record({
      user: 'u',
      device: 'local-computer',
      environment: 'default',
      action: 'TEST.secret',
      arguments: { apiKey: 'sk-abcdef123456', password: 'hunter22', command: 'Get-Process' },
      approval: 'NOT_REQUIRED',
      result: 'SUCCESS',
    });
    const entry = audit.list()[0];
    const args = JSON.stringify(entry.arguments);
    expect(args).not.toContain('sk-abcdef123456');
    expect(args).not.toContain('hunter22');
  });
});

describe('BY HOMIE port protection (Phase 8)', () => {
  it('reports port 3000 as byHomie when the peer check detects it', async () => {
    const ps = {
      rows: async (): Promise<string[][]> => [
        ['0.0.0.0', '3000', '4242', 'homie-server'],
        ['0.0.0.0', '8080', '99', 'web-app'],
      ],
      run: async () => ({ ok: true, stdout: '', stderr: '' }),
    } as unknown as PowerShellService;
    const svc = new NetworkInfoService(ps, async (port) => port === 3000);
    const ports = await svc.listeningPorts();
    const p3000 = ports.find((p) => p.port === 3000);
    expect(p3000?.byHomie).toBe(true);
    const p8080 = ports.find((p) => p.port === 8080);
    expect(p8080?.byHomie).toBeUndefined();
  });

  it('reports port 3000 as free when the peer check finds nothing', async () => {
    const ps = {
      rows: async (): Promise<string[][]> => [['0.0.0.0', '3000', '1', 'x']],
      run: async () => ({ ok: true, stdout: '', stderr: '' }),
    } as unknown as PowerShellService;
    const svc = new NetworkInfoService(ps, async () => false);
    const ports = await svc.listeningPorts();
    expect(ports.find((p) => p.port === 3000)?.byHomie).toBe(false);
  });
});