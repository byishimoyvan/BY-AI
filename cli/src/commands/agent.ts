import { BYAIRuntime } from '@by-ai-lab/runtime';
import { renderTable } from '../ui';
import { CliUsageError, ParsedArgs } from '../args';

/**
 * Phase 75 CLI: `byai agent` — status, tools, run, dry-run, cancel, undo,
 * history. Natural-language tasks are executed by the agentkit runtime with
 * the SAME tools/approvals as everything else (no second security system).
 */
export async function agentCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const [action, ...rest] = args.positional;
  const agent = runtime.agentRuntime();

  switch (action ?? 'status') {
    case 'status': {
      const tools = agent.getAvailableTools();
      const history = agent.getTaskHistory();
      const active = history.length;
      console.log('BY AI Agent');
      console.log(`  tools registered : ${tools.length}`);
      console.log(`  read-only        : ${tools.filter((t) => t.permission === 'READ_ONLY').length}`);
      console.log(`  approval-required: ${tools.filter((t) => t.permission === 'APPROVAL_REQUIRED').length}`);
      console.log(`  blocked          : ${tools.filter((t) => t.permission === 'BLOCKED').length}`);
      console.log(`  tasks this session: ${active}`);
      return;
    }

    case 'tools': {
      const tools = agent.getAvailableTools();
      if (tools.length === 0) {
        console.log('No tools registered.');
        return;
      }
      const rows = tools.map((t) => [t.id, t.name, t.permission, t.reversible ? 'yes' : 'no', t.parallelizable ? 'yes' : 'no']);
      console.log(renderTable(['tool', 'name', 'permission', 'reversible', 'parallel'], rows));
      console.log(`\n${tools.length} tool(s). Blocked tools never run; approval-required tools pause for the user.`);
      return;
    }

    case 'dry-run': {
      const request = rest.join(' ').trim();
      if (!request) throw new CliUsageError('Usage: byai agent dry-run "<request>"');
      const report = agent.dryRun(request);
      console.log(`DRY RUN — ${report.goal}`);
      for (const step of report.steps) {
        const marker = step.mutating ? '[mutating]' : '[read-only]';
        console.log(`  ${step.id}. ${marker} ${step.title}${step.tool ? ` (${step.tool})` : ''}`);
      }
      if (report.approvalsNeeded.length > 0) {
        console.log('\nApprovals needed:');
        for (const a of report.approvalsNeeded) {
          console.log(`  - ${a.action}: ${a.targets.join(', ')}`);
        }
      }
      console.log(`\n${report.note}`);
      return;
    }

    case 'run': {
      const request = rest.join(' ').trim();
      if (!request) throw new CliUsageError('Usage: byai agent run "<request>"');
      console.log(`Working: ${request}`);
      const result = await agent.executeTask(request);
      console.log(`\nStatus: ${result.status} (${result.durationMs} ms)`);
      console.log(result.summary);
      if (result.artifacts.length > 0) {
        console.log('\nFiles:');
        for (const line of result.artifacts.map((a) => `${a.change} ${a.path}`)) {
          console.log(`  - ${line}`);
        }
      }
      if (result.warnings.length > 0) {
        console.log('\nWarnings:');
        for (const w of result.warnings) console.log(`  - ${w}`);
      }
      if (result.errors.length > 0) {
        console.log('\nErrors:');
        for (const e of result.errors) console.log(`  - ${e}`);
      }
      console.log(`\nJournal: ${result.journalPath}`);
      return;
    }

    case 'history': {
      const history = agent.getTaskHistory();
      if (history.length === 0) {
        console.log('No agent tasks this session.');
        return;
      }
      const rows = history.map((h) => [
        h.taskId.slice(0, 8),
        h.status,
        `${h.durationMs} ms`,
        h.at.slice(0, 19),
        h.goal.slice(0, 50),
      ]);
      console.log(renderTable(['task', 'status', 'duration', 'at', 'goal'], rows));
      return;
    }

    case 'undo': {
      const id = rest[0];
      if (!id) throw new CliUsageError('Usage: byai agent undo <taskId>');
      const results = await (agent as unknown as { undoTask: (id: string) => Promise<Array<{ path: string; outcome: string; error?: string }>> }).undoTask(id);
      if (results.length === 0) {
        console.log('Nothing to undo for that task (no backups recorded).');
        return;
      }
      for (const r of results) {
        console.log(`  ${r.outcome.padEnd(16)} ${r.path}${r.error ? ` (${r.error})` : ''}`);
      }
      console.log('\nRestore complete.');
      return;
    }

    default:
      throw new CliUsageError(`Unknown agent action: ${action}. Use status | tools | run | dry-run | history | undo.`);
  }
}
