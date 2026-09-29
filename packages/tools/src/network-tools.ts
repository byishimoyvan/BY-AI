import { ToolDefinition } from '@by-ai-lab/shared';
import { z } from 'zod';

/**
 * Network tools are scaffolded but intentionally NOT enabled.
 * They respond truthfully that they are not enabled.
 */
export function createDisabledNetworkTools(): ToolDefinition[] {
  const disabledExecutor = async () => {
    throw new Error('Network tools are not enabled.');
  };

  const def = (id: string, name: string, description: string): ToolDefinition => ({
    id,
    name,
    description,
    category: 'network',
    risk: 'APPROVAL_REQUIRED',
    requiredPermissions: ['network:*'],
    inputSchema: z.object({}).passthrough(),
    outputSchema: z.object({}),
    executor: disabledExecutor,
  });

  return [
    def('network.inventory', 'Network inventory', 'List authorized devices. Not enabled.'),
    def('network.inspect', 'Inspect device', 'Inspect an authorized device. Not enabled.'),
    def('network.serviceInventory', 'Service inventory', 'List services on an authorized device. Not enabled.'),
    def('network.diagnose', 'Diagnose network', 'Diagnose authorized network issues. Not enabled.'),
  ];
}