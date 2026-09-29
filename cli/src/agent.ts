import { randomUUID } from 'crypto';
import { BYAIRuntime } from '@by-ai-lab/runtime';
import { AgentEvent } from '@by-ai-lab/agent';
import { confirm } from './repl';
import { box } from './ui';

export interface AgentTaskOptions {
  sessionId?: string;
  /** 'ask' prompts in the terminal; 'yes'/'no' auto-decide (used by scripts/tests). */
  approvals?: 'ask' | 'yes' | 'no';
}

/**
 * Run one natural-language task through the installed BY AI agent. Every event
 * is streamed to the terminal; approval-required tool calls pause for the
 * user's decision (unless auto-decided). Returns an exit code.
 */
export async function runAgentTask(runtime: BYAIRuntime, goal: string, opts: AgentTaskOptions = {}): Promise<number> {
  const connected = await runtime.connectAgent();
  if (!connected.ok) {
    console.error(box('AGENT UNAVAILABLE', [
      connected.reason ?? 'Unknown reason.',
      '',
      'The local runtime is still available:',
      '  byai status, doctor, project, schedule, security, memory, knowledge, terminal',
      '',
      'Configure the AI provider (see byai config / byai doctor), then retry.',
    ]));
    return 1;
  }

  const agent = runtime.agent!;
  const sessionId = opts.sessionId ?? randomUUID();

  agent.on(async (event: AgentEvent) => {
    switch (event.type) {
      case 'agent.plan_created':
        console.log('\nPlan:');
        event.plan.steps.forEach((s, i) => console.log(`  ${i + 1}. ${s.description}${s.tool ? ` [${s.tool}]` : ''}`));
        break;
      case 'tool.selected':
        console.log(`\n→ ${event.tool}`);
        break;
      case 'tool.started':
        console.log(`  running ${event.tool}...`);
        break;
      case 'tool.progress':
        console.log(`  ${event.message}`);
        break;
      case 'approval.required':
        await handleApproval(runtime, event.tool, event.reason, event.input, event.approvalId, opts.approvals);
        break;
      case 'approval.approved':
        console.log(`  ${event.tool}: approved`);
        break;
      case 'approval.rejected':
        console.log(`  ${event.tool}: rejected`);
        break;
      case 'tool.completed':
        console.log(`  ${event.tool}: done${event.mode ? ` (${event.mode})` : ''}`);
        break;
      case 'tool.failed':
        console.error(`  ${event.tool}: FAILED — ${event.error}`);
        break;
      case 'message.delta':
        process.stdout.write(event.content);
        break;
      default:
        break;
    }
  });

  console.log(`Task: ${goal}`);
  console.log('Agent plans, then runs tools; approval-required actions pause for your decision.\n');

  try {
    const { taskId, response, status } = await agent.run({
      userId: runtime.localUserId,
      sessionId,
      goal,
      maxIterations: runtime.config.maxAgentIterations,
    });
    process.stdout.write(`\n\nResult (${status}): ${response}\n`);
    console.log(`Task id: ${taskId}`);
    return status === 'COMPLETED' ? 0 : 1;
  } catch (err) {
    console.error(`\n[agent] failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

async function handleApproval(
  runtime: BYAIRuntime,
  tool: string,
  reason: string,
  input: unknown,
  approvalId: string,
  mode?: AgentTaskOptions['approvals']
): Promise<void> {
  const lines = [
    `Tool: ${tool}`,
    '',
    'Input:',
    ...String(JSON.stringify(input ?? {}, null, 0)).slice(0, 300).split('\n'),
    '',
    `Reason: ${reason}`,
  ];
  console.log(box('APPROVAL REQUIRED', lines));

  let approve: boolean;
  if (mode === 'yes') approve = true;
  else if (mode === 'no') approve = false;
  else approve = await confirm('Approve?', false);

  if (approve) {
    await runtime.approval.approve(approvalId, runtime.localUserId);
  } else {
    await runtime.approval.reject(approvalId, runtime.localUserId);
  }
}