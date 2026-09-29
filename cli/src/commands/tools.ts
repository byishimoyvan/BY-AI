import { BYAIRuntime } from '@by-ai-lab/runtime';
import { renderTable } from '../ui';

export async function toolsCommand(runtime: BYAIRuntime): Promise<void> {
  const tools = await runtime.toolList();
  if (tools.length === 0) {
    console.log('No tools registered.');
    return;
  }
  const rows: string[][] = [];
  for (const t of tools) {
    rows.push([
      t.id,
      t.name ?? '-',
      t.risk,
      t.permission ?? '-',
      t.enabled ? 'ON' : 'OFF',
    ]);
  }
  console.log(renderTable(['id', 'name', 'risk', 'permission', 'status'], rows));
  console.log(`\n${tools.length} tool(s) registered. Run 'byai security tools' for the security view.`);
}
