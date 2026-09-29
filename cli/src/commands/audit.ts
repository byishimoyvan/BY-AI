import { BYAIRuntime } from '@by-ai-lab/runtime';
import { renderTable } from '../ui';
import { CliUsageError, ParsedArgs } from '../args';
import { confirm } from '../repl';

/**
 * byai audit — the redacted activity log for Phase 8 device / control actions.
 *
 * Arguments are redacted before storage (SecretRedactor), so secrets never
 * appear here or in disk state.
 */
export async function auditCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0] ?? 'list';

  if (action === 'list') {
    const limit = 100;
    const entries = runtime.audit.list(limit);
    if (entries.length === 0) {
      console.log('No recorded audit events yet.');
      return;
    }
    console.log(renderTable(
      ['id', 'at', 'user', 'device', 'action', 'arguments', 'approved', 'result'],
      entries.map((e) => [
        e.id.slice(0, 8),
        e.timestamp,
        e.user,
        e.device,
        e.action,
        String(e.arguments ? JSON.stringify(e.arguments).slice(0, 60) : ''),
        String(e.approval ?? ''),
        e.result ?? '',
      ])
    ));
    if (entries.length >= limit) console.log(`\n(showing ${entries.length}; full log is capped at 500 events)`);
    return;
  }

  if (action === 'clear') {
    const n = runtime.audit.list(100).length;
    if (n === 0) {
      console.log('Audit log is already empty.');
      return;
    }
    const ok = await confirm(`Delete ${n} audit event(s)? Logs cannot be recovered.`, false);
    if (!ok) {
      console.log('Cancelled.');
      return;
    }
    const cleared = runtime.audit.clear();
    console.log(`Cleared ${cleared} audit event(s).`);
    return;
  }

  throw new CliUsageError(`Unknown audit action '${action}'. Use list | clear.`);
}