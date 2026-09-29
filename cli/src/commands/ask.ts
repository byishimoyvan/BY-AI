import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { BYAIRuntime } from '@by-ai-lab/runtime';
import { AgentEvent, AgentMode, describeRunFailure } from '@by-ai-lab/agent';
import { RequestPipeline } from '@by-ai-lab/router';
import { createDiff } from '@by-ai-lab/shared';
import { CliUsageError, ParsedArgs, flagString } from '../args';
import { confirm } from '../repl';
import { touchBackgroundJob } from '../background';

const VALID_MODES: AgentMode[] = ['GENERAL', 'DEVELOPER', 'DEBUGGER', 'RESEARCHER', 'SECURITY'];

/**
 * `byai ask "<goal>"` runs the installed BY AI agent. The agent persists
 * tasks/history and every approval-required tool call pauses for the user's
 * APPROVE/REJECT decision here in the terminal.
 *
 * Flags: --mode <GENERAL|DEVELOPER|DEBUGGER|RESEARCHER|SECURITY>
 *        --bg-job <id>   internal: runs in a detached background child; approval-required
 *                        steps are auto-rejected (they need an interactive decision), and
 *                        the outcome is written back to the background job file.
 *
 * Phase 72: a question the router can answer locally (the time, today's date,
 * arithmetic, a greeting) is answered before connectAgent() is even called, so
 * it works with no model installed and never touches the runtime.
 */
const localPipeline = new RequestPipeline();

async function answerLocally(goal: string): Promise<string | null> {
  const decision = localPipeline.classify({ text: goal });
  if (decision.category !== 'FAST_LOCAL') return null;
  const result = localPipeline.solveLocal(goal);
  return result?.answer ?? null;
}
export async function askCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const bgJobId = flagString(args, 'bg-job');
  const goal = args.positional.join(' ').trim();
  if (!goal) throw new CliUsageError('ask requires a goal: byai ask "Fix the failing test in hello-by"');

  const modeRaw = (flagString(args, 'mode') ?? 'GENERAL').toUpperCase() as AgentMode;
  if (!VALID_MODES.includes(modeRaw)) {
    throw new CliUsageError(`--mode must be one of: ${VALID_MODES.join(', ')}`);
  }
  runtime.agentMode = modeRaw;

  // ---- Phase 72 gate: answer local questions before touching the runtime.
  const localAnswer = await answerLocally(goal);
  if (localAnswer !== null) {
    console.log(`Question: ${goal}`);
    console.log('Result: ' + localAnswer);
    if (bgJobId) {
      await touchBackgroundJob(bgJobId, {
        status: 'COMPLETED',
        response: localAnswer,
        finishedAt: new Date().toISOString(),
      });
    }
    return;
  }

  const connected = await runtime.connectAgent();
  if (!connected.ok) {
    console.error('Agent not available:');
    console.error(`  ${connected.reason ?? 'unknown reason'}`);
    console.error('\nYour local runtime still works: use byai status, doctor, project, terminal, schedule.');
    if (bgJobId) {
      await touchBackgroundJob(bgJobId, {
        status: 'FAILED',
        error: connected.reason ?? 'agent not connected',
        finishedAt: new Date().toISOString(),
      });
    }
    process.exitCode = 1;
    return;
  }

  const agent = runtime.agent!;
  const sessionId = randomUUID();
  const responding = new Set<string>();
  let progressed = true;
  // Approval-required steps need a human decision. When there is no terminal to
  // ask on (background job, piped/CI/automation input) we must never block
  // forever waiting for an answer that can never come: reject loudly instead.
  const nonInteractive = Boolean(bgJobId) || process.stdin.isTTY === false;

  agent.on(async (event: AgentEvent) => {
    switch (event.type) {
      case 'agent.plan_created':
        console.log('\nPlan:');
        event.plan.steps.forEach((s, i) => console.log(`  ${i + 1}. ${s.description}${s.tool ? ` [${s.tool}]` : ''}`));
        break;
      case 'tool.selected':
        console.log(`\n[agent] will call ${event.tool}`);
        break;
      case 'tool.started':
        console.log(`\n[agent] running ${event.tool}...`);
        break;
      case 'tool.progress':
        console.log(`[${event.tool}] ${event.message}`);
        break;
      case 'approval.required':
        console.log(`\n[approval] ${event.tool}: ${event.reason}`);
        if (event.input) console.log(`  input: ${JSON.stringify(event.input).slice(0, 200)}`);
        if (event.tool === 'filesystem.write') {
          const input = event.input as { path?: string; content?: string };
          if (input?.path) {
            const target = path.isAbsolute(input.path)
              ? input.path
              : path.join(runtime.config.workspaceRoot, input.path);
            let before = '';
            try {
              before = fs.existsSync(target) ? fs.readFileSync(target, 'utf-8') : '';
            } catch (err) {
              before = '';
            }
            const existed = before.length > 0;
            console.log(`\n--- change set (${existed ? 'update' : 'new file'} ${target}) ---`);
            if (input.content) {
              console.log(createDiff(before, input.content, path.basename(target)).split('\n').slice(0, 40).join('\n'));
            }
            console.log('--- end change set ---');
          }
        }
        if (nonInteractive) {
          // No human can answer here: approvals cannot be granted, so reject
          // loudly and let the run end honestly instead of hanging on stdin.
          console.log(
            `[no-terminal] ${event.tool} needs an interactive approval — auto-rejecting. ` +
              `Re-run 'byai ask "${goal.slice(0, 80)}"' in an interactive terminal, or use 'byai run --background'.`
          );
          await runtime.approval.reject(event.approvalId, runtime.localUserId);
          progressed = false;
          break;
        }
        const approve = await confirm('[approve]', false);
        if (approve) {
          await runtime.approval.approve(event.approvalId, runtime.localUserId);
        } else {
          await runtime.approval.reject(event.approvalId, runtime.localUserId);
        }
        break;
      case 'approval.approved':
        console.log(`[agent] ${event.tool} approved`);
        break;
      case 'approval.rejected':
        console.log(`[agent] ${event.tool} rejected by you`);
        break;
      case 'tool.completed':
        console.log(`[agent] ${event.tool} done`);
        break;
      case 'change_set':
        console.log(`\n[change set] ${event.created ? 'created' : 'updated'} ${event.path}`);
        if (event.diff) {
          console.log(event.diff.split('\n').slice(0, 40).map((l) => `  ${l}`).join('\n'));
        }
        break;
      case 'tool.failed':
        console.log(`[agent] ${event.tool} FAILED: ${event.error}`);
        break;
      case 'agent.local_fallback':
        console.log(`\n[agent] live model unreachable (${event.reason.slice(0, 120)}).`);
        console.log(`  Continuing deterministically — calling the REAL tool ${event.tool} for "${goal}".`);
        break;
      case 'agent.failed':
        console.log(`\n[agent] FAILED: ${event.error}`);
        break;
      case 'message.delta':
        if (!responding.has('delta')) console.log('\n[agent]');
        responding.add('delta');
        process.stdout.write(event.content);
        break;
      case 'agent.completed':
        console.log('');
        break;
    }
  });

  console.log(`Question: ${goal}`);
  console.log(`Session:  ${sessionId}`);
  console.log(`Mode:     ${modeRaw}`);
  console.log('The agent plans, then runs tools; approval-required actions pause for your decision.');

  try {
    const { taskId, response, status } = await agent.run({
      userId: runtime.localUserId,
      sessionId,
      goal,
      maxIterations: runtime.config.maxAgentIterations,
    });

    console.log('');
    if (responding.has('delta')) console.log('');
    process.stdout.write('\nResult: ' + response + '\n');
    console.log(`\nTask ${taskId} -> ${status}`);

    if (status !== 'COMPLETED') {
      const trace = agent.lastTrace;
      if (trace) {
        const failureDetail = describeRunFailure(trace);
        console.log('\nFailure detail:');
        console.log(failureDetail);
        console.log('\nInspect the run with: byai tasks trace');
      } else {
        console.log('Inspect the run with: byai tasks trace');
      }
    } else {
      console.log('\nInspect the run with: byai tasks trace');
    }

    if (bgJobId) {
      const reason =
        status !== 'COMPLETED'
          ? progressed
            ? `agent finished with status ${status}`
            : 'needs_interactive_approval'
          : progressed
            ? undefined
            : 'needs_interactive_approval';
      await touchBackgroundJob(bgJobId, {
        status: reason === 'needs_interactive_approval' ? 'NEEDS_INTERACTION' : status === 'COMPLETED' ? 'COMPLETED' : 'FAILED',
        taskId,
        response,
        ...(reason ? { error: reason } : {}),
        finishedAt: new Date().toISOString(),
      });
    }
  } catch (err) {
    console.error(`\n[agent] failed: ${err instanceof Error ? err.message : String(err)}`);
    if (bgJobId) {
      await touchBackgroundJob(bgJobId, {
        status: 'FAILED',
        error: (err as Error).message ?? String(err),
        finishedAt: new Date().toISOString(),
      });
    }
    process.exitCode = 1;
  }
}