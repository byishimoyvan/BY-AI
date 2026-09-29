import { BYAIRuntime } from '@by-ai-lab/runtime';
import { renderStatus } from '../ui';

export async function statusCommand(runtime: BYAIRuntime): Promise<void> {
  const report = await runtime.status();
  console.log(renderStatus(report));
}