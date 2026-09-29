import { ToolDefinition } from '@by-ai-lab/shared';
import { ToolRegistry } from './registry';
import { createFilesystemTools } from './fs-tools';
import { createTerminalTool } from './terminal-tool';
import { createProjectTools } from './project-tools';
import { createGitTools } from './git-tools';
import { createDisabledNetworkTools } from './network-tools';

export { ToolRegistry } from './registry';
export * from './fs-tools';
export * from './project-tools';
export * from './git-tools';

export interface ToolkitConfig {
  workspaceRoot: string;
  terminalEnabled: boolean;
  terminalTimeoutMs?: number;
  networkToolsEnabled?: boolean;
}

export function createToolkit(config: ToolkitConfig): ToolRegistry {
  const registry = new ToolRegistry();

  for (const tool of createFilesystemTools({ workspaceRoot: config.workspaceRoot })) {
    registry.register(tool);
  }
  for (const tool of createProjectTools({ workspaceRoot: config.workspaceRoot })) {
    registry.register(tool);
  }
  for (const tool of createGitTools({ workspaceRoot: config.workspaceRoot })) {
    registry.register(tool);
  }

  registry.register(
    createTerminalTool({
      workspaceRoot: config.workspaceRoot,
      timeoutMs: config.terminalTimeoutMs ?? 30_000,
      enabled: config.terminalEnabled,
    })
  );

  if (!config.networkToolsEnabled) {
    for (const tool of createDisabledNetworkTools()) {
      registry.register(tool);
      registry.disable(tool.id);
    }
  }

  return registry;
}

export async function listTools(registry: ToolRegistry) {
  return registry.list().map((t: ToolDefinition) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    category: t.category,
    risk: t.risk,
    permission: t.requiredPermissions[0] ?? null,
    enabled: registry.isEnabled(t.id),
  }));
}