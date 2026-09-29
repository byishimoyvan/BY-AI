import { BYAIRuntime } from '@by-ai-lab/runtime';
import { renderTable } from '../ui';
import { CliUsageError, ParsedArgs, requirePositional } from '../args';
import { confirm } from '../repl';

export async function knowledgeCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0] ?? 'list';

  if (action === 'list') {
    const sources = await runtime.knowledge.list();
    if (sources.length === 0) {
      console.log('Knowledge is empty. Learn something with: byai learn <file|dir|url>');
      return;
    }
    const rows = sources.map((s) => [
      s.name,
      String(s.chunks),
      s.type,
      s.status.toLowerCase(),
      s.collection ?? '-',
      new Date(s.importedAt).toISOString().slice(0, 19),
    ]);
    console.log(renderTable(['name', 'chunks', 'type', 'status', 'collection', 'imported'], rows));
    const stats = await runtime.knowledge.stats().catch(() => null);
    if (stats) console.log(`\nTotal: ${stats.sources} source(s), ${stats.chunks} chunk(s)`);
    return;
  }

  if (action === 'status') {
    const stats = await runtime.knowledge.stats();
    console.log(`Sources:           ${stats.sources}`);
    console.log(`Chunks:            ${stats.chunks}`);
    console.log(`Embedded chunks:   ${stats.embeddedChunks}`);
    console.log(`Collections:       ${stats.collections}`);
    console.log(`Failed imports:    ${stats.failed}`);
    console.log(`Vector search:     ${stats.vectorReady ? 'ACTIVE' : 'INACTIVE (keyword fallback)'}`);
    console.log(`Keyword search:    ${stats.keywordReady ? 'ACTIVE (no API needed)' : 'NO SOURCES'}`);
    if (!stats.vectorReady && stats.chunks > 0) {
      console.log('\nEmbeddings are not in use. To enable vector search:');
      console.log('  1. Add AI_EMBEDDING_MODEL="text-embedding-3-small" (and a valid AI_API_KEY) to .env');
      console.log('  2. Run: byai knowledge rebuild');
    }
    return;
  }

  if (action === 'collections') {
    const cols = await runtime.knowledge.collections();
    if (cols.length === 0) {
      console.log('No collections yet.');
      return;
    }
    const rows = cols.map((c) => [c.name, String(c.sources), c.description ?? '-']);
    console.log(renderTable(['collection', 'sources', 'description'], rows));
    return;
  }

  if (action === 'search') {
    const query = requirePositional(args, 1, 'search query');
    const { hits, report } = await runtime.knowledge.searchDetailed(query, { limit: 10 });
    if (hits.length === 0) {
      console.log(`No knowledge matches "${query}".`);
      return;
    }
    const mode = report.mode === 'vector' ? 'VECTOR' : 'KEYWORD';
    const how = report.candidateChunks > 0 && !report.vectorActive
      ? ` (embeddings unavailable — keyword fallback)`
      : '';
    console.log(`Search mode: ${mode}${how} | ${report.candidateChunks} chunks scanned → ${report.selectedChunks} results (${report.contextTokens} ctx tokens)\n`);
    for (const h of hits) {
      console.log(`[${h.relevance.toUpperCase()}] ${h.sourceName} (${scoreText(h.score)})${h.sourcePath ? ` — ${h.sourcePath}` : ''}`);
      console.log(`  ${h.content.slice(0, 240).replace(/\s+/g, ' ')}`);
      console.log('');
    }
    return;
  }

  if (action === 'inspect') {
    const id = requirePositional(args, 1, 'source id or name');
    const list = await runtime.knowledge.list();
    const match = (await runtime.knowledge.inspect(id)) ?? (list.find((s) => s.name === id) ? await runtime.knowledge.inspect(list.find((s) => s.name === id)!.id) : null);
    if (!match) {
      console.error(`Knowledge source '${id}' not found. Use: byai knowledge list`);
      process.exitCode = 1;
      return;
    }
    console.log(`Name:       ${match.name}`);
    console.log(`ID:         ${match.id}`);
    console.log(`Type:       ${match.type}`);
    console.log(`Status:     ${match.status}`);
    console.log(`Collection: ${match.collectionName ?? 'default'}`);
    console.log(`Path:       ${match.path ?? '-'}`);
    console.log(`URL:        ${match.url ?? '-'}`);
    console.log(`Bytes:      ${match.sizeBytes}`);
    console.log(`Created:    ${match.createdAt}`);
    console.log(`Updated:    ${match.updatedAt}`);
    console.log(`Chunks:     ${match.chunks.length} (${match.chunks.filter((c) => c.embedding.length > 0).length} embedded)`);
    const meta = (match.metadata ?? {}) as Record<string, unknown>;
    if (Object.keys(meta).length) console.log(`Metadata:   ${JSON.stringify(meta)}`);
    if (match.error) console.log(`Error:      ${match.error}`);
    return;
  }

  if (action === 'remove') {
    const name = requirePositional(args, 1, 'source name');
    const sources = await runtime.knowledge.list();
    const hit = sources.find((s) => s.name === name) ?? (await runtime.knowledge.inspect(name));
    if (!hit) {
      console.error(`Source '${name}' not found.`);
      process.exitCode = 1;
      return;
    }
    const ok = await confirm(`Remove knowledge source '${hit.name}'?`, false);
    if (!ok) {
      console.log('Cancelled.');
      return;
    }
    await runtime.knowledge.delete(hit.id);
    console.log(`Removed knowledge source '${hit.name}'.`);
    return;
  }

  if (action === 'refresh') {
    const id = requirePositional(args, 1, 'source id or name');
    const sources = await runtime.knowledge.list();
    const hit = sources.find((s) => s.name === id) ?? (await runtime.knowledge.inspect(id));
    if (!hit) {
      console.error(`Source '${id}' not found.`);
      process.exitCode = 1;
      return;
    }
    const r = await runtime.knowledge.refresh(hit.id);
    console.log(`Refreshed '${r.sourceName}' → ${r.chunks} chunk(s), status UPDATED.`);
    return;
  }

  if (action === 'rebuild') {
    const ok = await confirm('Re-run embeddings for all sources that lack vectors. Continue?', false);
    if (!ok) {
      console.log('Cancelled.');
      return;
    }
    const res = await runtime.knowledge.rebuildEmbeddings();
    console.log(`Rebuilt ${res.updated} source(s). Chunks still without embeddings: ${res.stillWithoutEmbedding}.`);
    console.log(res.vectorReady ? 'Vector search is now active.' : 'Still no embeddings — check doctor: embedding model / knowledge-vector.');
    return;
  }

  throw new CliUsageError(
    `Unknown knowledge action '${action}'. Use list | status | collections | search <q> | inspect <name|id> | remove <name> | refresh <name|id> | rebuild.`
  );
}

function scoreText(score?: number): string {
  return score === undefined ? '-' : score.toFixed(3);
}