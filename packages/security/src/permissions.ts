export type RiskLevel = 'SAFE' | 'APPROVAL_REQUIRED' | 'BLOCKED';

export const PERMISSIONS: Record<string, RiskLevel> = {
  'filesystem.list': 'SAFE',
  'filesystem.read': 'SAFE',
  'filesystem.search': 'SAFE',
  'filesystem.write': 'APPROVAL_REQUIRED',
  'filesystem.mkdir': 'APPROVAL_REQUIRED',
  'filesystem.delete': 'APPROVAL_REQUIRED',
  'project.create': 'APPROVAL_REQUIRED',
  'project.delete': 'APPROVAL_REQUIRED',
  'project.inspect': 'SAFE',
  'project.test': 'SAFE',
  'git.status': 'SAFE',
  'git.diff': 'SAFE',
  'git.log': 'SAFE',
  'git.branch': 'SAFE',
  'git.commit': 'APPROVAL_REQUIRED',
  'terminal.execute': 'APPROVAL_REQUIRED',
  'knowledge.upload': 'APPROVAL_REQUIRED',
  'knowledge.index': 'APPROVAL_REQUIRED',
  'knowledge.search': 'SAFE',
  'network.inventory': 'APPROVAL_REQUIRED',
  'network.inspect': 'APPROVAL_REQUIRED',
  'network.serviceInventory': 'APPROVAL_REQUIRED',
  'network.diagnose': 'APPROVAL_REQUIRED',
  'lab.start': 'APPROVAL_REQUIRED',
  'lab.stop': 'APPROVAL_REQUIRED',
};

export class PermissionService {
  constructor(private overrides: Record<string, RiskLevel> = {}) {}

  riskLevel(toolId: string): RiskLevel {
    if (this.overrides[toolId]) return this.overrides[toolId];
    return PERMISSIONS[toolId] ?? 'BLOCKED';
  }

  isSafe(toolId: string): boolean {
    return this.riskLevel(toolId) === 'SAFE';
  }

  requiresApproval(toolId: string): boolean {
    return this.riskLevel(toolId) === 'APPROVAL_REQUIRED';
  }

  isBlocked(toolId: string): boolean {
    return this.riskLevel(toolId) === 'BLOCKED';
  }
}

/** Server-side enforcement for a tool execution request coming from any client. */
export async function authorizeTool(
  toolId: string,
  opts: {
    userId: string;
    service?: PermissionService;
    networkEnabled?: boolean;
  }
): Promise<{ allowed: boolean; risk: RiskLevel; reason?: string }> {
  const service = opts.service ?? new PermissionService();
  const risk = service.riskLevel(toolId);

  if (risk === 'BLOCKED') {
    return { allowed: false, risk, reason: 'BLOCKED', };
  }

  if (toolId.startsWith('network.') && !opts.networkEnabled) {
    return { allowed: false, risk, reason: 'Network tools are not enabled.' };
  }

  return { allowed: true, risk };
}