import { BYAIRuntime } from '@by-ai-lab/runtime';
import { ApprovalError } from '@by-ai-lab/security';
import { renderTable } from '../ui';
import { CliUsageError, ParsedArgs, requirePositional } from '../args';

export async function approvalsCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0] ?? 'list';

  if (action === 'list') {
    const records = await runtime.approval.findPendingForUser(runtime.localUserId);
    if (records.length === 0) {
      console.log('No pending approvals.');
      return;
    }
    const rows = records.map((r) => [
      r.id,
      r.toolId,
      r.risk,
      r.status,
      r.createdAt.toISOString(),
      String(JSON.stringify(r.input)).slice(0, 60),
    ]);
    console.log(renderTable(['id', 'tool', 'risk', 'status', 'created', 'input'], rows));
    return;
  }

  if (!['approve', 'reject', 'cancel'].includes(action)) {
    throw new CliUsageError(`Unknown approvals action '${action}'. Use list | approve <id> | reject <id> | cancel <id>.`);
  }

  const id = requirePositional(args, 1, 'approval id');
  try {
    const record =
      action === 'approve'
        ? await runtime.approval.approve(id, runtime.localUserId)
        : action === 'reject'
          ? await runtime.approval.reject(id, runtime.localUserId)
          : await runtime.approval.cancel(id, runtime.localUserId);
    console.log(`Approval ${id} -> ${record.status}`);
  } catch (err) {
    if (err instanceof ApprovalError) {
      console.error(`ERROR ${err.code}: ${err.message}`);
      process.exitCode = 1;
      return;
    }
    throw err;
  }
}