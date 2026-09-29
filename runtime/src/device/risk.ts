export type ActionRisk = 'SAFE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' | 'BLOCKED';

export interface RiskDecision {
  domain: string;
  action: string;
  risk: ActionRisk;
  permission: string;
  reason: string;
}

export type RiskDomain =
  | 'PROCESS'
  | 'SERVICE'
  | 'SYSTEM'
  | 'NETWORK'
  | 'DEVICE'
  | 'REMOTE'
  | 'FILES'
  | 'SECURITY'
  | 'POWER'
  | 'TERMINAL';

type RiskRow = {
  risk: ActionRisk;
  reason: string;
  permission: string;
};

const POLICY: Record<string, RiskRow> = {
  // Process inspection (read-only) is safe; process control needs approval.
  'PROCESS.list': { risk: 'SAFE', permission: 'process.list', reason: 'Read-only process listing.' },
  'PROCESS.inspect': { risk: 'SAFE', permission: 'process.inspect', reason: 'Read-only process inspection.' },
  'PROCESS.query': { risk: 'SAFE', permission: 'process.query', reason: 'Read-only process search.' },
  'PROCESS.stop': { risk: 'HIGH', permission: 'process.stop', reason: 'Terminating a process can lose unsaved work. Requires explicit approval.' },
  'PROCESS.control': { risk: 'HIGH', permission: 'process.control', reason: 'Changing process state requires explicit approval.' },

  // Service management.
  'SERVICE.list': { risk: 'SAFE', permission: 'service.list', reason: 'Read-only service listing.' },
  'SERVICE.inspect': { risk: 'SAFE', permission: 'service.inspect', reason: 'Read-only service inspection.' },
  'SERVICE.start': { risk: 'MEDIUM', permission: 'service.start', reason: 'Starting a service changes system state. Requires approval.' },
  'SERVICE.stop': { risk: 'MEDIUM', permission: 'service.stop', reason: 'Stopping a service can interrupt the system. Requires approval.' },
  'SERVICE.restart': { risk: 'MEDIUM', permission: 'service.restart', reason: 'Restarting a service changes system state. Requires approval.' },
  'SERVICE.config': { risk: 'HIGH', permission: 'service.config', reason: 'Changing a service configuration requires explicit approval.' },

  // Local system inspection.
  'SYSTEM.info': { risk: 'SAFE', permission: 'system.info', reason: 'Read-only system information.' },
  'SYSTEM.resources': { risk: 'SAFE', permission: 'system.resources', reason: 'Read-only resources snapshot.' },
  'SYSTEM.powerStatus': { risk: 'SAFE', permission: 'system.powerStatus', reason: 'Read-only power state.' },
  'SYSTEM.shutdown': { risk: 'CRITICAL', permission: 'system.shutdown', reason: 'Shutting the machine down is CRITICAL and needs strong confirmation.' },
  'SYSTEM.restart': { risk: 'CRITICAL', permission: 'system.restart', reason: 'Restarting the machine is CRITICAL and needs strong confirmation.' },
  'SYSTEM.hibernate': { risk: 'LOW', permission: 'system.hibernate', reason: 'Hibernating suspends the machine; confirm before running.' },
  'SYSTEM.sleep': { risk: 'LOW', permission: 'system.sleep', reason: 'Sleeping suspends the machine; confirm before running.' },

  // Network management: inspection is safe, diagnostics are low, anything that
  // touches other machines or scanning is gated or blocked.
  'NETWORK.info': { risk: 'SAFE', permission: 'network.info', reason: 'Read-only local network information.' },
  'NETWORK.interfaces': { risk: 'SAFE', permission: 'network.interfaces', reason: 'Read-only network interface listing.' },
  'NETWORK.connections': { risk: 'SAFE', permission: 'network.connections', reason: 'Read-only TCP connection listing.' },
  'NETWORK.ports': { risk: 'SAFE', permission: 'network.ports', reason: 'Read-only listening-port listing.' },
  'NETWORK.ping': { risk: 'LOW', permission: 'network.ping', reason: 'Single-host diagnostic ping; confirm before running (never scans).' },
  'NETWORK.environmentCreate': { risk: 'MEDIUM', permission: 'network.environmentCreate', reason: 'Creating a network environment is recorded and requires approval.' },
  'NETWORK.environmentList': { risk: 'SAFE', permission: 'network.environmentList', reason: 'Read-only network environment listing.' },
  'NETWORK.scan': { risk: 'BLOCKED', permission: 'network.scan', reason: 'Arbitrary network scanning is blocked. Only single, user-provided diagnostics are allowed.' },

  // Device lifecycle: discovery is not authorization; authorization is explicit.
  'DEVICE.list': { risk: 'SAFE', permission: 'device.list', reason: 'Read-only device listing.' },
  'DEVICE.inspect': { risk: 'SAFE', permission: 'device.inspect', reason: 'Read-only device inspection.' },
  'DEVICE.health': { risk: 'LOW', permission: 'device.health', reason: 'Health check touches a known device; confirm first.' },
  'DEVICE.discover': { risk: 'MEDIUM', permission: 'device.discover', reason: 'Registering a discovered device requires approval (discovery is not authorization).' },
  'DEVICE.pair': { risk: 'MEDIUM', permission: 'device.pair', reason: 'Pairing a device records your intent to authorize it. Requires approval.' },
  'DEVICE.authorize': { risk: 'HIGH', permission: 'device.authorize', reason: 'Authorizing a device grants it local control capabilities. Strong confirmation required.' },
  'DEVICE.revoke': { risk: 'HIGH', permission: 'device.revoke', reason: 'Revoking a device is a security action; requires explicit confirmation.' },
  'DEVICE.block': { risk: 'HIGH', permission: 'device.block', reason: 'Blocking a device is a security action; requires explicit confirmation.' },
  'DEVICE.agentPrepare': { risk: 'MEDIUM', permission: 'device.agentPrepare', reason: 'Preparing an agent installer is explicit and requires approval.' },

  // Remote actions run on AUTHORIZED devices only and are capability-gated.
  'REMOTE.exec': { risk: 'MEDIUM', permission: 'remote.exec', reason: 'Runs a command on an authorized device. Requires approval.' },
  'REMOTE.files.list': { risk: 'LOW', permission: 'remote.files.list', reason: 'Lists files on an authorized device.' },
  'REMOTE.files.read': { risk: 'LOW', permission: 'remote.files.read', reason: 'Reads a file on an authorized device.' },
  'REMOTE.files.write': { risk: 'HIGH', permission: 'remote.files.write', reason: 'Writes to an authorized device. Requires explicit approval.' },
  'REMOTE.files.delete': { risk: 'CRITICAL', permission: 'remote.files.delete', reason: 'Deleting a file on a device is CRITICAL and needs strong confirmation.' },
  'REMOTE.screenCapture': { risk: 'CRITICAL', permission: 'remote.screenCapture', reason: 'Screen capture is surveillance-only and needs an explicit sensitive-capability grant.' },
  'REMOTE.audio': { risk: 'CRITICAL', permission: 'remote.audio', reason: 'Audio capture is surveillance-only and needs an explicit sensitive-capability grant.' },
  'REMOTE.camera': { risk: 'CRITICAL', permission: 'remote.camera', reason: 'Camera capture is surveillance-only and needs an explicit sensitive-capability grant.' },
  'REMOTE.session.request': { risk: 'MEDIUM', permission: 'remote.session.request', reason: 'Requesting an assisted session requires approval.' },

  // Files inside the workspace.
  'FILES.list': { risk: 'SAFE', permission: 'filesystem.list', reason: 'Read-only file listing.' },
  'FILES.read': { risk: 'SAFE', permission: 'filesystem.read', reason: 'Read-only file read.' },
  'FILES.write': { risk: 'MEDIUM', permission: 'filesystem.write', reason: 'Writing a file requires approval.' },
  'FILES.delete': { risk: 'HIGH', permission: 'filesystem.delete', reason: 'Deleting a file requires explicit approval.' },

  // Security controls: disabling/muting them is BLOCKED.
  'SECURITY.scan': { risk: 'SAFE', permission: 'security.scan', reason: 'Read-only security scan.' },
  'SECURITY.alerts': { risk: 'SAFE', permission: 'security.alerts', reason: 'Read-only alert history.' },
  'SECURITY.firewallDisable': { risk: 'BLOCKED', permission: 'security.firewallDisable', reason: 'Disabling the firewall is BLOCKED. BY AI never disables security controls.' },
  'SECURITY.accountCreate': { risk: 'BLOCKED', permission: 'security.accountCreate', reason: 'Creating user accounts is BLOCKED.' },
  'SECURITY.credentialAccess': { risk: 'BLOCKED', permission: 'security.credentialAccess', reason: 'Accessing credentials is BLOCKED.' },

  // Terminal (workspace-confined) as classified by CommandPolicy.
  'TERMINAL.execute': { risk: 'MEDIUM', permission: 'terminal.execute', reason: 'Runs a command in the authorized workspace. Requires approval (reclassified by CommandPolicy).' },
};

const DEFAULT_ROW: RiskRow = {
  risk: 'BLOCKED',
  permission: 'unknown.action',
  reason: 'No policy defined for this action; treated as BLOCKED.',
};

/**
 * Centralized, data-driven risk policy. Every local-control, device or network
 * action maps to exactly one risk level through this table so permission logic
 * is never scattered across the codebase. Approval semantics:
 *   SAFE      - run directly
 *   LOW       - may run by policy; caller may show a light confirmation
 *   MEDIUM    - explicit approval required
 *   HIGH      - explicit approval + strong warning
 *   CRITICAL  - strong confirmation (and sensitive-capability grant for remote)
 *   BLOCKED   - never run
 */
export class RiskAssessment {
  assess(domain: RiskDomain, action: string): RiskDecision {
    const row = POLICY[`${domain}.${action}`] ?? DEFAULT_ROW;
    return { domain, action, risk: row.risk, permission: row.permission, reason: row.reason };
  }

  requiresApproval(risk: ActionRisk): boolean {
    return risk === 'MEDIUM' || risk === 'HIGH' || risk === 'CRITICAL';
  }

  isBlocked(risk: ActionRisk): boolean {
    return risk === 'BLOCKED';
  }

  isSafe(risk: ActionRisk): boolean {
    return risk === 'SAFE';
  }

  isLow(risk: ActionRisk): boolean {
    return risk === 'LOW';
  }
}

export type { RiskRow };

export { POLICY, DEFAULT_ROW };