import path from 'path';
import { AgentRunner } from '@by-ai-lab/agent';
import { createToolkit } from '@by-ai-lab/tools';
import { createAIProvider, isConfigured } from '@by-ai-lab/ai';
import { PermissionService, ApprovalService } from '@by-ai-lab/security';
import { prisma } from '@by-ai-lab/database';

function workspaceRoot(): string {
  // cwd is apps/web during Next runtime
  const configured = process.env.WORKSPACE_ROOT || '../../workspace';
  return path.resolve(process.cwd(), configured);
}

export function getWorkspaceRoot(): string {
  return workspaceRoot();
}

export function getConfig() {
  const demoMode = (process.env.DEMO_MODE ?? 'true') === 'true';
  const maxIterations = Number(process.env.MAX_AGENT_ITERATIONS ?? 8);
  const terminalEnabled = (process.env.TERMINAL_ENABLED ?? 'false') === 'true';
  const networkEnabled = (process.env.NETWORK_TOOLS_ENABLED ?? 'false') === 'true';

  return {
    demoMode,
    maxIterations,
    terminalEnabled,
    networkEnabled,
    workspaceRoot: workspaceRoot(),
    model: {
      configured: isConfigured({
        apiKey: process.env.AI_API_KEY,
        model: process.env.AI_MODEL,
      }),
      model: process.env.AI_MODEL || 'gpt-4o-mini',
      baseUrl: process.env.AI_BASE_URL || 'https://api.openai.com/v1',
    },
  };
}

export function createRunner() {
  const cfg = getConfig();
  const registry = createRegistry();
  const provider = createAIProvider({
    apiKey: process.env.AI_API_KEY,
    baseUrl: process.env.AI_BASE_URL,
    model: process.env.AI_MODEL,
    embeddingModel: process.env.AI_EMBEDDING_MODEL,
    demoMode: cfg.demoMode,
    workspaceRoot: cfg.workspaceRoot,
  });

  const permission = new PermissionService();
  const approval = new ApprovalService(prisma);

  return new AgentRunner({
    db: prisma,
    registry,
    provider,
    permission,
    approval,
    workspaceRoot: cfg.workspaceRoot,
    demoMode: cfg.demoMode,
    maxIterations: cfg.maxIterations,
  });
}

export function createRegistry() {
  const cfg = getConfig();
  return createToolkit({
    workspaceRoot: cfg.workspaceRoot,
    terminalEnabled: cfg.terminalEnabled,
    terminalTimeoutMs: Number(process.env.TERMINAL_TIMEOUT_MS ?? 30_000),
    networkToolsEnabled: cfg.networkEnabled,
  });
}

export async function listTools() {
  const cfg = getConfig();
  const registry = createToolkit({
    workspaceRoot: cfg.workspaceRoot,
    terminalEnabled: cfg.terminalEnabled,
    networkToolsEnabled: cfg.networkEnabled,
  });
  return registry.list().map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    category: t.category,
    risk: t.risk,
    permission: t.requiredPermissions[0] ?? null,
    enabled: registry.isEnabled(t.id),
  }));
}