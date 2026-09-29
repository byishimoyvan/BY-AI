import { BYAIRuntime } from '@by-ai-lab/runtime';
import path from 'path';
import fs from 'fs';
import { confirm } from '../repl';
import { CliUsageError, ParsedArgs, requirePositional, flagString, flagBool } from '../args';
import { touchBackgroundJob } from '../background';

/**
 * `byai learn <file> | dir <folder> | <https-url>` — teach BY AI from local
 * files, whole folders (with .gitignore/.byaiignore rules) or a web page.
 * Output is staged and honest: it reports exactly what was indexed, which
 * mode search will run in, what was skipped, and what failed.
 */
export async function learnCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0];
  const collection = flagString(args, 'collection');
  const background = flagBool(args, 'background');
  const bgJobId = flagString(args, 'bg-job');
  const useName = flagString(args, 'name');

  const finishBg = async (status: 'COMPLETED' | 'FAILED', message: string) => {
    if (bgJobId) await touchBackgroundJob(bgJobId, { status, response: message, finishedAt: new Date().toISOString() }).catch(() => {});
  };

  try {
    if (action === 'dir' || action === 'folder') {
      const dir = requirePositional(args, 1, 'directory to learn');
      await learnDir(runtime, dir, { collection, background, bgJobId });
      await finishBg('COMPLETED', `Learned directory ${dir}.`);
      return;
    }

    const target = args.positional[1] ?? action;
    if (!target) throw new CliUsageError('learn requires a target: byai learn <file|dir|url> [--collection name]');

    const isUrl = /^https?:\/\//i.test(target);
    const resolved = path.resolve(runtime.config.workspaceRoot, target);
    if (!isUrl && fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      await learnDir(runtime, target, { collection, background, bgJobId });
      await finishBg('COMPLETED', `Learned directory ${target}.`);
      return;
    }

    if (isUrl) {
      console.log(`Fetching: ${target}`);
    } else {
      console.log(`Importing: ${resolved}`);
    }
    const t0 = Date.now();
    const r = isUrl
      ? await runtime.knowledge.importUrl(target, { collection, name: useName })
      : await runtime.knowledge.importFile(resolved, { collection, name: useName });

    const stats = await runtime.knowledge.stats().catch(() => null);
    console.log(`\n  Source:     ${r.sourceName}`);
    console.log(`  Type:       ${r.type}`);
    console.log(`  Chunks:     ${r.chunks}`);
    if (r.embedded > 0) {
      console.log(`  Embeddings: ${r.embedded}/${r.chunks} (vector search active)`);
    } else {
      console.log(`  Embeddings: none — vector search unavailable (${r.collectionName ? 'see doctor: knowledge-vector' : 'no AI_EMBEDDING_MODEL / provider unreachable'}). Keyword search will be used.`);
    }
    console.log(`  Collection: ${r.collectionName ?? 'default'}`);
    if (r.redacted) console.log(`  Note:       secret-like values were redacted before storage.`);
    console.log(`  Time:       ${Math.round(Date.now() - t0)}ms`);
    if (stats) console.log(`\nKnowledge is now ${stats.sources} source(s) / ${stats.chunks} chunk(s).`);
    if (background) console.log('\nBackground learn finished. Check `byai tasks background`.');
    await finishBg('COMPLETED', `Learned ${r.sourceName} (${r.chunks} chunks).`);
  } catch (err) {
    await finishBg('FAILED', err instanceof Error ? err.message : String(err));
    console.error(`\nLearn failed: ${err instanceof Error ? err.message : String(err)}`);
    console.log('See byai doctor, or run: byai knowledge list');
    process.exitCode = 1;
  }
}

async function learnDir(runtime: BYAIRuntime, dirSpec: string, opts: { collection?: string; background?: boolean; bgJobId?: string }) {
  const dir = path.resolve(runtime.config.workspaceRoot, dirSpec);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new CliUsageError(`Directory not found: ${dir}`);
  }

  const statsBefore = await runtime.knowledge.stats().catch(() => null);
  if (!opts.bgJobId && statsBefore && statsBefore.chunks > 0 && !opts.collection) {
    if (!(await confirm('Knowledge already exists. Import into the same collection?', true))) {
      console.log('Cancelled.');
      return;
    }
  }

  console.log(`Indexing directory: ${dir}`);
  console.log('  - honours .gitignore / .byaiignore, skips node_modules, build output, .env*, keys');
  console.log('  - supported: text/markdown/code, PDF, DOCX, JSON/YAML/TOML, HTML\n');

  const t0 = Date.now();
  const batch = await runtime.knowledge.importDir(dir, { collection: opts.collection });

  for (const r of batch.imported) {
    const mode = r.embedded > 0 ? 'vector' : 'keyword';
    console.log(`  ✓ ${r.sourceName.padEnd(48)} ${r.chunks} chunk(s) [${mode}]${r.redacted ? ' [redacted]' : ''}`);
  }
  for (const s of batch.skipped) console.log(`  ∼ skipped ${s.path}: ${s.reason}`);
  for (const f of batch.failed) console.log(`  ✗ failed ${f.path}: ${f.message}`);

  console.log(`\nDone: ${batch.imported.length}/${batch.requested} file(s) imported in ${Math.round(Date.now() - t0)}ms.`);
  if (batch.failed.length) {
    console.log(`${batch.failed.length} file(s) failed — byai knowledge status for details.`);
  }
  console.log(
    batch.vectorReady
      ? 'Vector search is active for this collection.'
      : 'No embeddings stored — search runs in keyword mode (set AI_EMBEDDING_MODEL to enable vector search).'
  );
}