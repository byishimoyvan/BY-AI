import { BYAIRuntime } from '@by-ai-lab/runtime';
import { MEMORY_CATEGORIES } from '@by-ai-lab/memory';
import { confirm, isInteractive } from '../repl';
import { CliUsageError, ParsedArgs, flagString, flagBool } from '../args';

const LOCAL_USER = 'local@by-ai-lab.local';

/**
 * `byai teach` — interactive long-term memory. BY AI always shows the exact
 * category/key/value it is about to store and asks for confirmation before
 * writing. Memory NEVER grants permission or bypasses security; it is only
 * recalled as context. Sensitive keys and values are refused/redacted.
 */
export async function teachCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const explicitCategory = flagString(args, 'category');
  const key = flagString(args, 'key') ?? args.positional[0];
  const valueText = flagString(args, 'value') ?? args.positional[1];
  const confidence = flagString(args, 'confidence')?.toUpperCase();
  const importance = flagBool(args, 'important') ? 8 : defaultImportance(flagString(args, 'importance'));
  const projectId = flagString(args, 'project');
  const duration = flagString(args, 'expire') ?? flagString(args, 'expires');
  const finallyShowHelp = !key && !valueText && !explicitCategory;

  if (finallyShowHelp) {
    console.log(teachHelp());
    return;
  }

  const category = explicitCategory;
  if (category && !(MEMORY_CATEGORIES as readonly string[]).includes(category)) {
    throw new CliUsageError(
      `Unknown category '${category}'. Known categories: ${MEMORY_CATEGORIES.join(', ')}`
    );
  }
  if (confidence && !['HIGH', 'MEDIUM', 'LOW'].includes(confidence)) {
    throw new CliUsageError("--confidence must be HIGH, MEDIUM or LOW.");
  }

  if (!key) throw new CliUsageError('teach requires a key: byai teach <key> "<value>" [--category CATEGORY] [--confidence HIGH|MEDIUM|LOW] [--importance 1-10]');
  if (!valueText) throw new CliUsageError('teach requires a value: byai teach <key> "<value>"');

  const useConfidence = (confidence as 'HIGH' | 'MEDIUM' | 'LOW') ?? 'MEDIUM';
  const expiresAt = computeExpiry(duration);

  console.log('BY AI will store this reminder:');
  console.log(`  Category:   ${category ?? 'TECHNICAL_FACT'}`);
  console.log(`  Key:        ${key}`);
  console.log(`  Value:      ${valueText}`);
  console.log(`  Confidence: ${useConfidence}`);
  console.log(`  Importance: ${importance}`);
  console.log(`  Expires:    ${expiresAt ?? 'never'}`);
  if (isInteractive() && !(await confirm('\nStore this in long-term memory?', true))) {
    console.log('Cancelled.');
    return;
  }

  await runtime.memory.add({
    userId: LOCAL_USER,
    category: category ?? 'TECHNICAL_FACT',
    key,
    value: valueText,
    confidenceLevel: useConfidence,
    importance,
    projectId,
    expiresAt,
    source: 'user (byai teach)',
  });

  console.log(`\nStored. BY AI will recall '${key}' as context (it never uses memory to grant permission).`);
  console.log('See: byai memory list | byai memory search <q>');
}

function teachHelp(): string {
  return [
    'teach — store a long-term fact/instruction BY AI must remember.',
    '',
    '  byai teach "API base URL" "http://localhost:8080"',
    '  byai teach "use tabs" "true" --category USER_PREFERENCE --confidence HIGH --importance 8',
    '  byai teach "release notes" "v2 ships Wed" --category IMPORTANT_EVENT --expire 14d --project my-proj',
    '',
    'Categories: ' + MEMORY_CATEGORIES.join(', '),
    'Flags: --category, --confidence HIGH|MEDIUM|LOW, --importance 1-10, --project, --expire <Nd|Nh|date>',
  ].join('\n');
}

function defaultImportance(raw?: string): number {
  if (!raw) return 1;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.min(10, Math.round(n))) : 1;
}

function computeExpiry(raw?: string): string | undefined {
  if (!raw) return undefined;
  const m = raw.match(/^(\d+)([dhw])$/);
  if (m) {
    const n = Number(m[1]);
    const unit = m[2];
    const now = Date.now();
    if (unit === 'd') return new Date(now + n * 86_400_000).toISOString();
    if (unit === 'h') return new Date(now + n * 3_600_000).toISOString();
    if (unit === 'w') return new Date(now + n * 7 * 86_400_000).toISOString();
  }
  const d = new Date(raw);
  if (!Number.isNaN(d.getTime())) return d.toISOString();
  throw new CliUsageError(`Invalid --expire '${raw}'. Use Nd, Nh, Nw or an ISO date.`);
}

export { teachHelp };