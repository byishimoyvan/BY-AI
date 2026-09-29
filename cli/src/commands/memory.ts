import { BYAIRuntime } from '@by-ai-lab/runtime';
import { renderTable } from '../ui';
import { CliUsageError, ParsedArgs, requirePositional } from '../args';
import { confirm } from '../repl';

const LOCAL_USER = 'local@by-ai-lab.local';

export async function memoryCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0] ?? 'list';

  if (action === 'list') {
    const rows = await runtime.memory.list(LOCAL_USER);
    if (rows.length === 0) {
      console.log('No memory entries yet. Teach BY AI with: byai teach');
      return;
    }
    const table = rows.map((r) => [
      r.category,
      r.key,
      String(r.value ?? '').slice(0, 50),
      confidenceOf(r),
      String(r.importance ?? 1),
      (r.updatedAt ?? r.createdAt ?? '-').slice(0, 19),
    ]);
    console.log(renderTable(['category', 'key', 'value', 'conf', 'imp', 'updated'], table));
    return;
  }

  if (action === 'search') {
    const query = requirePositional(args, 1, 'search query');
    const hits = await runtime.memory.searchRanked(LOCAL_USER, query, 20);
    if (hits.length === 0) {
      console.log(`No memory matches "${query}".`);
      return;
    }
    const table = hits.map((h) => [
      h.entry.category,
      h.entry.key,
      String(h.entry.value ?? '').slice(0, 50),
      h.relevance.toLowerCase(),
      confidenceOf(h.entry),
      (h.entry.updatedAt ?? h.entry.createdAt ?? '-').slice(0, 19),
    ]);
    console.log(renderTable(['category', 'key', 'value', 'rel', 'conf', 'updated'], table));
    return;
  }

  if (action === 'inspect') {
    const key = requirePositional(args, 1, 'memory key');
    const rows = await runtime.memory.list(LOCAL_USER);
    const hit = rows.find((r) => r.key === key || `${r.category}:${r.key}` === key);
    if (!hit) {
      console.error(`No memory '${key}'.`);
      process.exitCode = 1;
      return;
    }
    console.log(`Category:   ${hit.category}`);
    console.log(`Key:        ${hit.key}`);
    console.log(`Value:      ${JSON.stringify(hit.value)}`);
    console.log(`Confidence: ${confidenceOf(hit)} (${hit.confidence?.toFixed(2)})`);
    console.log(`Importance: ${hit.importance ?? 1}`);
    console.log(`Project:    ${hit.projectId ?? '-'}`);
    console.log(`Source:     ${hit.source ?? '-'}`);
    console.log(`Created:    ${hit.createdAt ?? '-'}`);
    console.log(`Updated:    ${hit.updatedAt ?? '-'}`);
    console.log(`Last used:  ${hit.lastUsedAt ?? '-'}`);
    console.log(`Expires:    ${hit.expiresAt ?? 'never'}`);
    return;
  }

  if (action === 'forget') {
    const key = requirePositional(args, 1, 'memory key');
    const rows = await runtime.memory.list(LOCAL_USER);
    const hit = rows.find((r) => r.key === key || `${r.category}:${r.key}` === key);
    if (!hit) {
      console.error(`No memory '${key}'. Use: byai memory list`);
      process.exitCode = 1;
      return;
    }
    if (!(await confirm(`Forget memory '${hit.category}:${hit.key}'?`, false))) {
      console.log('Cancelled.');
      return;
    }
    await runtime.memory.delete(LOCAL_USER, hit.category, hit.key);
    console.log(`Forgot '${hit.key}'.`);
    return;
  }

  if (action === 'stats') {
    const s = await runtime.memory.stats(LOCAL_USER);
    console.log(`Total entries:   ${s.total}`);
    console.log(`Active:          ${s.active}`);
    console.log(`Expired (pruned): ${s.expired}`);
    console.log(`Low importance:  ${s.lowImportance}`);
    console.log('By confidence:');
    for (const lvl of ['HIGH', 'MEDIUM', 'LOW'] as const) console.log(`  ${lvl}: ${s.byConfidence[lvl]}`);
    console.log('By category:');
    for (const [cat, n] of Object.entries(s.categories).sort((a, b) => b[1] - a[1])) console.log(`  ${cat}: ${n}`);
    return;
  }

  if (action === 'clear') {
    const category = args.positional[1];
    const scope = category ? ` category '${category}'` : ' ALL memory';
    const ok = await confirm(`This permanently removes ${scope}. Continue?`, false);
    if (!ok) {
      console.log('Cancelled.');
      return;
    }
    const removed = await runtime.memory.clear(LOCAL_USER, category);
    console.log(`Removed ${removed} memory entr${removed === 1 ? 'y' : 'ies'}.`);
    return;
  }

  throw new CliUsageError(
    `Unknown memory action '${action}'. Use list | search <q> | inspect <key> | forget <key> | stats | clear [category].`
  );
}

function confidenceOf(r: { confidenceLevel?: string; confidence?: number }): string {
  if (r.confidenceLevel) return r.confidenceLevel;
  const c = r.confidence ?? 1;
  if (c >= 0.85) return 'HIGH';
  if (c >= 0.55) return 'MEDIUM';
  return 'LOW';
}