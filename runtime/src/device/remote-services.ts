import { ApprovalRecord, ApprovalServiceLike, classifyCommand, ShellKind } from '@by-ai-lab/security';
import { ActivityAuditLog } from '../audit';
import { DeviceError, DeviceRegistry } from './device-registry';
import { DeviceConnector, DeviceConnectorMap, RemoteExecRequest, RemoteFileWriteResult } from './connector';
import { RiskAssessment, RiskDecision } from './risk';
import { RuntimeLogger } from '../logging';

export type DecisionMaker = (record: ApprovalRecord, preview: { risk: string; device: string; action: string }) => Promise<boolean>;

export interface RemoteCommandOutcome {
  deviceId: string;
  deviceName: string;
  ok: boolean;
  blocked?: boolean;
  approved: boolean;
  approvalId?: string;
  auditId?: string;
  risk: RiskDecision;
  result?: RemoteExecResultLike;
  error?: string;
}

interface RemoteExecResultLike {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  durationMs: number;
  truncated: boolean;
  timedOut: boolean;
}

export interface RemoteCommandServiceOptions {
  registry: DeviceRegistry;
  connectors: DeviceConnectorMap;
  approval: ApprovalServiceLike;
  risk: RiskAssessment;
  audit: ActivityAuditLog;
  logger: RuntimeLogger;
  userId: string;
  shellKind: ShellKind;
  approvalTtlMs?: number;
}

/**
 * Remote command execution against AUTHORIZED devices. Gate order is strict:
 *   1. authorization + capability (device registry)
 *   2. CommandPolicy classification (BLOCKED commands are refused)
 *   3. risk policy + explicit approval (MEDIUM and above)
 *   4. execution through the connector
 *   5. redacted audit trail
 * The command runs on the connector only after an APPROVED decision.
 */
export class RemoteCommandService {
  constructor(private opts: RemoteCommandServiceOptions) {}

  async execute(deviceId: string, input: RemoteExecRequest, decide: DecisionMaker): Promise<RemoteCommandOutcome> {
    const device = this.opts.registry.assertExecutable(deviceId, 'TERMINAL_EXECUTE');
    const connector = this.opts.connectors.get(deviceId);
    if (!connector) {
      this.auditBlocked(deviceId, device.environment, 'REMOTE.exec', input, 'no connector registered for device');
      throw new DeviceError('DEVICE_NO_CONNECTOR', `No connector is registered for device ${device.name}.`);
    }
    if (!connector.supports('exec')) {
      this.auditBlocked(deviceId, device.environment, 'REMOTE.exec', input, 'connector does not support exec');
      throw new DeviceError('DEVICE_NO_CAPABILITY', `Connector for ${device.name} does not support exec.`);
    }

    const { category, reason } = classifyCommand(input.command, this.opts.shellKind);
    if (category === 'BLOCKED') {
      const auditId = this.opts.audit.record({
        user: this.opts.userId,
        device: deviceId,
        environment: device.environment,
        action: 'REMOTE.exec',
        tool: 'device.exec',
        arguments: { command: input.command },
        approval: 'NOT_REQUIRED',
        result: 'BLOCKED',
        error: reason ?? 'BLOCKED command',
      });
      this.opts.logger.security(`REMOTE command BLOCKED on ${device.name}`, { command: input.command });
      return {
        deviceId,
        deviceName: device.name,
        ok: false,
        blocked: true,
        approved: false,
        auditId: auditId.id,
        risk: this.opts.risk.assess('REMOTE', 'exec'),
        error: reason ?? 'Command is blocked by CommandPolicy.',
      };
    }

    const risk = this.opts.risk.assess('REMOTE', 'exec');
    const preview = {
      risk: risk.risk,
      device: device.name,
      action: `REMOTE ACTION: run command on ${device.name}`,
    };

    let approved: boolean;
    let approvalId: string | undefined;

    // SAFE commands on the local machine auto-run (same rule as the terminal);
    // anything on a remote/mock device or any non-SAFE command needs approval.
    if (category === 'SAFE' && device.kind === 'computer') {
      approved = true;
    } else {
      const record = await this.opts.approval.create({
        userId: this.opts.userId,
        toolId: 'device.exec',
        risk: risk.risk,
        reason: preview.action,
        input: { command: input.command, cwd: input.cwd },
        ttlMs: this.opts.approvalTtlMs ?? 5 * 60 * 1000,
      });
      approvalId = record.id;
      const decision = await decide(record, preview);
      if (decision) {
        await this.opts.approval.approve(record.id, this.opts.userId).catch(() => undefined);
        approved = true;
      } else {
        await this.opts.approval.reject(record.id, this.opts.userId).catch(() => undefined);
        approved = false;
      }
    }

    if (!approved) {
      const record = approvalId ? await this.opts.approval.getOrThrow(approvalId).catch(() => undefined) : undefined;
      this.opts.audit.record({
        user: this.opts.userId,
        device: deviceId,
        environment: device.environment,
        action: 'REMOTE.exec',
        tool: 'device.exec',
        arguments: { command: input.command },
        approval: 'REJECTED',
        result: 'REJECTED',
        error: record ? `command rejected (${record.status})` : 'command rejected',
      });
      this.opts.logger.security(`REMOTE commando rejected on ${device.name}`, { command: input.command });
      return {
        deviceId,
        deviceName: device.name,
        ok: false,
        approved: false,
        approvalId,
        risk,
        error: 'Command rejected by the user.',
      };
    }

    const started = Date.now();
    const result = await connector.exec(input);
    const auditId = this.opts.audit.record({
      user: this.opts.userId,
      device: deviceId,
      environment: device.environment,
      action: 'REMOTE.exec',
      tool: 'device.exec',
      arguments: { command: input.command },
      approval: approvalId ? 'APPROVED' : 'AUTO',
      result: result.exitCode === 0 ? 'SUCCESS' : 'FAILED',
      durationMs: Date.now() - started,
      error: result.exitCode === 0 ? undefined : result.stderr.split(/\r?\n/)[0] || undefined,
    });
    return {
      deviceId,
      deviceName: device.name,
      ok: result.exitCode === 0,
      approved: true,
      approvalId,
      risk,
      result,
      auditId: auditId.id,
    };
  }

  private auditBlocked(deviceId: string, environment: string, action: string, args: unknown, error: string) {
    this.opts.audit.record({
      user: this.opts.userId,
      device: deviceId,
      environment,
      action,
      arguments: args,
      approval: 'NOT_REQUIRED',
      result: 'BLOCKED',
      error,
    });
    this.opts.logger.security(`REMOTE action blocked: ${action} (${error})`, { device: deviceId });
  }
}

export interface RemoteFileServiceOptions {
  registry: DeviceRegistry;
  connectors: DeviceConnectorMap;
  approval: ApprovalServiceLike;
  risk: RiskAssessment;
  audit: ActivityAuditLog;
  logger: RuntimeLogger;
  userId: string;
}

export interface RemoteFileOutcome<T> {
  deviceId: string;
  deviceName: string;
  ok: boolean;
  approved: boolean;
  approvalId?: string;
  risk: RiskDecision;
  data?: T;
  error?: string;
}

/** Read-only file access on AUTHORIZED devices + approval-gated writes. */
export class RemoteFileService {
  constructor(private opts: RemoteFileServiceOptions) {}

  async list(deviceId: string, target: string): Promise<RemoteFileOutcome<unknown>> {
    return this.gate(deviceId, 'FILES_READ', 'REMOTE.files.list', 'files.list', { target }, async (connector) => connector.listFiles(target));
  }

  async read(deviceId: string, target: string, maxBytes?: number): Promise<RemoteFileOutcome<unknown>> {
    return this.gate(deviceId, 'FILES_READ', 'REMOTE.files.read', 'files.read', { target }, (connector) =>
      connector.readFile(target, maxBytes ?? 1_000_000)
    );
  }

  async write(deviceId: string, target: string, content: string, decide: DecisionMaker): Promise<RemoteFileOutcome<RemoteFileWriteResult>> {
    const device = this.opts.registry.assertExecutable(deviceId, 'FILES_WRITE');
    const connector = this.opts.connectors.get(deviceId);
    if (!connector || !connector.supports('files.write')) {
      throw new DeviceError('DEVICE_NO_CONNECTOR', `No write-capable connector for ${device.name}.`);
    }

    const risk = this.opts.risk.assess('REMOTE', 'files.write');
    const record = await this.opts.approval.create({
      userId: this.opts.userId,
      toolId: 'device.files.write',
      risk: risk.risk,
      reason: `REMOTE ACTION: write file on ${device.name}`,
      input: { target, size: content.length },
      ttlMs: 5 * 60 * 1000,
    });
    const approved = await decide(record, { risk: risk.risk, device: device.name, action: `write file ${target}` });
    if (approved) await this.opts.approval.approve(record.id, this.opts.userId).catch(() => undefined);
    else await this.opts.approval.reject(record.id, this.opts.userId).catch(() => undefined);

    if (!approved) {
      this.opts.audit.record({
        user: this.opts.userId,
        device: deviceId,
        environment: device.environment,
        action: 'REMOTE.files.write',
        arguments: { target },
        approval: 'REJECTED',
        result: 'REJECTED',
      });
      return { deviceId, deviceName: device.name, ok: false, approved: false, approvalId: record.id, risk };
    }

    const started = Date.now();
    const result = await connector.writeFile(target, content);
    const auditId = this.opts.audit.record({
      user: this.opts.userId,
      device: deviceId,
      environment: device.environment,
      action: 'REMOTE.files.write',
      arguments: { target },
      approval: 'APPROVED',
      result: result.ok ? 'SUCCESS' : 'FAILED',
      durationMs: Date.now() - started,
      error: result.error,
    });
    return { deviceId, deviceName: device.name, ok: result.ok, approved: true, approvalId: record.id, risk, data: { ...result, auditId: auditId.id } as RemoteFileWriteResult & { auditId: string } };
  }

  async delete(deviceId: string, target: string, decide: DecisionMaker): Promise<RemoteFileOutcome<{ auditId: string }>> {
    const device = this.opts.registry.assertExecutable(deviceId, 'FILES_WRITE');
    const connector = this.opts.connectors.get(deviceId);
    if (!connector || !connector.supports('files.delete')) {
      throw new DeviceError('DEVICE_NO_CONNECTOR', `No delete-capable connector for ${device.name}.`);
    }
    const risk = this.opts.risk.assess('REMOTE', 'files.delete');
    const record = await this.opts.approval.create({
      userId: this.opts.userId,
      toolId: 'device.files.delete',
      risk: risk.risk,
      reason: `CRITICAL: delete file on ${device.name}`,
      input: { target },
      ttlMs: 5 * 60 * 1000,
    });
    const approved = await decide(record, { risk: risk.risk, device: device.name, action: `DELETE file ${target}` });
    if (approved) await this.opts.approval.approve(record.id, this.opts.userId).catch(() => undefined);
    else await this.opts.approval.reject(record.id, this.opts.userId).catch(() => undefined);
    if (!approved) {
      this.opts.audit.record({
        user: this.opts.userId,
        device: deviceId,
        environment: device.environment,
        action: 'REMOTE.files.delete',
        arguments: { target },
        approval: 'REJECTED',
        result: 'REJECTED',
      });
      return { deviceId, deviceName: device.name, ok: false, approved: false, approvalId: record.id, risk };
    }
    const result = await connector.deleteFile(target);
    const auditId = this.opts.audit.record({
      user: this.opts.userId,
      device: deviceId,
      environment: device.environment,
      action: 'REMOTE.files.delete',
      arguments: { target },
      approval: 'APPROVED',
      result: result.ok ? 'SUCCESS' : 'FAILED',
      error: result.error,
    });
    return { deviceId, deviceName: device.name, ok: result.ok, approved: true, approvalId: record.id, risk, data: { auditId: auditId.id } };
  }

  private async gate<T>(deviceId: string, capability: 'FILES_READ' | 'FILES_WRITE', action: string, tool: string, args: unknown, run: (c: DeviceConnector) => Promise<T>): Promise<RemoteFileOutcome<T>> {
    const device = this.opts.registry.assertExecutable(deviceId, capability);
    const connector = this.opts.connectors.get(deviceId);
    if (!connector) throw new DeviceError('DEVICE_NO_CONNECTOR', `No connector is registered for ${device.name}.`);
    const risk = this.opts.risk.assess('REMOTE', action.slice('REMOTE.'.length));
    const started = Date.now();
    try {
      const data = await run(connector);
      this.opts.audit.record({
        user: this.opts.userId,
        device: deviceId,
        environment: device.environment,
        action,
        tool,
        arguments: args,
        approval: 'NOT_REQUIRED',
        result: 'SUCCESS',
        durationMs: Date.now() - started,
      });
      return { deviceId, deviceName: device.name, ok: true, approved: true, risk, data };
    } catch (err) {
      this.opts.audit.record({
        user: this.opts.userId,
        device: deviceId,
        environment: device.environment,
        action,
        tool,
        arguments: args,
        approval: 'NOT_REQUIRED',
        result: 'FAILED',
        durationMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      });
      return { deviceId, deviceName: device.name, ok: false, approved: true, risk, error: err instanceof Error ? err.message : String(err) };
    }
  }
}