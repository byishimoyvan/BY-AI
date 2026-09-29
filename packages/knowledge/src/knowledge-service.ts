import fs from 'fs/promises';
import path from 'path';
import { AIProvider } from '@by-ai-lab/ai';
import { SecretRedactor } from '@by-ai-lab/security';
import { KnowledgeBackend, KnowledgeSearchHit, KnowledgeSearchOptions, KnowledgeStats, KnowledgeRetrievalReport, SearchMode, RelevanceTier } from './types';
import { estimateTokens } from './chunker';
import { extractText, ExtractError } from './extract';
import { prepareSource } from './ingest';
import { walkDirectory } from './dir-ingest';
import { fetchUrl, UrlIngestError, validateUrl } from './url-ingest';
import { buildProjectIndex, ProjectIndexResult, renderProjectIndexMarkdown } from './project-index';

export interface KnowledgeServiceOptions {
  backend: KnowledgeBackend;
  provider?: AIProvider;
  defaultCollection?: string;
}

export interface ImportOptions {
  name?: string;
  collection?: string;
  metadata?: Record<string, unknown>;
}

export class KnowledgeError extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message);
    this.name = 'KnowledgeError';
  }
}

export interface KnownImportResult {
  sourceId: string;
  sourceName: string;
  collectionName: string | null;
  chunks: number;
  embedded: number;
  type: string;
  tokens: number;
  redacted: boolean;
}

export interface ImportBatchResult {
  collection: string | null;
  requested: number;
  imported: KnownImportResult[];
  failed: { path: string; code: string; message: string }[];
  skipped: { path: string; reason: string }[];
  vectorReady: boolean;
}

const MAX_IMPORT_BYTES = 50 * 1024 * 1024;

export class KnowledgeService {
  constructor(private readonly opts: KnowledgeServiceOptions) {}

  get name() {
    return 'KNOWLEDGE';
  }

  private async embed(text: string): Promise<number[]> {
    if (!this.opts.provider) return [];
    try {
      return await this.opts.provider.embed(text);
    } catch {
      return [];
    }
  }

  /**
   * Import a local file into knowledge:
   * validate -> extract (redact secrets) -> chunk -> embed -> dedupe/store.
   */
  async importFile(filePath: string, options: ImportOptions = {}): Promise<KnownImportResult> {
    const resolved = path.resolve(filePath);
    let stat;
    try {
      stat = await fs.stat(resolved);
    } catch {
      throw new KnowledgeError('FILE_NOT_FOUND', `File not found: ${filePath}`);
    }
    if (!stat.isFile()) {
      throw new KnowledgeError('NOT_A_FILE', `Not a file: ${filePath}`);
    }
    if (stat.size > MAX_IMPORT_BYTES) {
      throw new KnowledgeError('CONTENT_TOO_LARGE', `File exceeds the ${MAX_IMPORT_BYTES / 1024 / 1024} MB import limit.`);
    }

    let extracted;
    try {
      extracted = await extractText(resolved);
    } catch (err) {
      if (err instanceof ExtractError) {
        throw new KnowledgeError(err.code, err.message);
      }
      throw err;
    }

    return this.importText({
      name: options.name ?? path.basename(resolved),
      text: extracted.text,
      type: extracted.type,
      path: resolved,
      collection: options.collection ?? this.opts.defaultCollection,
      metadata: options.metadata,
      pages: extracted.pages,
    });
  }

  /**
   * Download and import a single URL (http/https only). Private hosts and
   * robots.txt disallows are respected — see url-ingest.ts.
   */
  async importUrl(rawUrl: string, options: ImportOptions = {}): Promise<KnownImportResult> {
    validateUrl(rawUrl);
    let fetched;
    try {
      fetched = await fetchUrl(rawUrl);
    } catch (e) {
      if (e instanceof UrlIngestError) throw new KnowledgeError(e.code, e.message);
      throw new KnowledgeError('FETCH_FAILED', (e as Error).message);
    }

    const u = new URL(fetched.finalUrl);
    const name = options.name ?? (u.pathname === '/' || !u.pathname ? u.host.replace(/^www\./, '') : (u.pathname.split('/').pop() || u.host.replace(/^www\./, '') || 'page'));
    let pages: string[] | undefined;
    if (fetched.type === 'pdf') {
      // Re-extract with page tracking for PDF URLs so citations stay honest.
      // The buffer was consumed by fetchUrl, so re-download is required.
      pages = undefined;
    }
    return this.importText({
      name: `${name} (web)`,
      text: fetched.text,
      type: fetched.type === 'text' ? 'html' : fetched.type,
      url: fetched.finalUrl,
      collection: options.collection ?? this.opts.defaultCollection,
      metadata: {
        ...(options.metadata ?? {}),
        contentType: fetched.contentType,
        title: fetched.title,
        pageUrl: fetched.finalUrl,
        notes: fetched.notes,
      },
      pages,
    });
  }

  /**
   * Recursively import a directory. Honours .gitignore/.byaiignore and
   * built-in safety excludes (.env*, keys, node_modules, ...). Each file is
   * imported independently; failures are collected, never fatal.
   */
  async importDir(dirPath: string, options: ImportOptions = {}): Promise<ImportBatchResult> {
    const dir = path.resolve(dirPath);
    let stat;
    try {
      stat = await fs.stat(dir);
    } catch {
      throw new KnowledgeError('DIR_NOT_FOUND', `Directory not found: ${dirPath}`);
    }
    if (!stat.isDirectory()) throw new KnowledgeError('NOT_A_DIRECTORY', `Not a directory: ${dirPath}`);
    if (options.collection) {
      await this.opts.backend.ensureCollection(options.collection, 'Imported by BY AI learn --collection');
    }

    const files = await walkDirectory(dir);
    const collection = options.collection ?? this.opts.defaultCollection ?? path.basename(dir);
    await this.opts.backend.ensureCollection(collection, 'Imported by BY AI learn');

    const imported: KnownImportResult[] = [];
    const failed: ImportBatchResult['failed'] = [];
    const skipped: ImportBatchResult['skipped'] = [];

    for (const f of files) {
      try {
        imported.push(await this.importFile(f.absPath, { ...options, collection, name: f.relPath.split('/').pop() }));
      } catch (e) {
        if (e instanceof KnowledgeError) {
          failed.push({ path: f.relPath, code: e.code, message: e.message });
        } else {
          failed.push({ path: f.relPath, code: 'UNKNOWN', message: (e as Error).message });
        }
      }
    }

    const stats = await this.stats();
    return {
      collection,
      requested: files.length,
      imported,
      failed,
      skipped,
      vectorReady: stats.vectorReady,
    };
  }

  /**
   * Index a codebase as a project knowledge map (files, symbols, entry
   * points). See project-index.ts for what the map contains.
   */
  async importProject(dirPath: string, options: ImportOptions = {}): Promise<{ result: KnownImportResult; index: ProjectIndexResult }> {
    const dir = path.resolve(dirPath);
    let index: ProjectIndexResult;
    try {
      index = await buildProjectIndex(dir);
    } catch (e) {
      throw new KnowledgeError('PROJECT_UNREADABLE', `Could not index project at ${dir}: ${(e as Error).message}`);
    }
    const markdown = renderProjectIndexMarkdown(index);
    const result = await this.importText({
      name: `${path.basename(dir) || 'project'} (project map)`,
      text: markdown,
      type: 'text',
      path: dir,
      collection: options.collection ?? this.opts.defaultCollection,
      metadata: {
        ...(options.metadata ?? {}),
        kind: 'project-map',
        projectRoot: dir,
        indexedFiles: index.fileCount,
        languages: index.languages,
      },
    });
    return { result, index };
  }

  /**
   * Import raw text: validate -> redact secrets -> chunk -> embed -> store.
   */
  async importText(input: {
    name: string;
    text: string;
    type: string;
    path?: string;
    url?: string;
    collection?: string;
    metadata?: Record<string, unknown>;
    /** Real page texts for PDFs; enables page-number citations. */
    pages?: string[];
  }): Promise<KnownImportResult> {
    const text = input.text.trim();
    if (!text) throw new KnowledgeError('EMPTY_CONTENT', 'Document has no readable content.');
    if (Buffer.byteLength(text, 'utf-8') > MAX_IMPORT_BYTES) {
      throw new KnowledgeError('CONTENT_TOO_LARGE', 'Document exceeds the 50 MB import limit.');
    }

    const redacted = SecretRedactor.redactString(text);
    const wasRedacted = redacted !== text;

    const collection = input.collection ?? this.opts.defaultCollection;
    if (collection) {
      await this.opts.backend.ensureCollection(collection, 'Imported by BY AI learn');
    }

    const prepared = await prepareSource({
      content: redacted,
      type: input.type,
      name: input.name,
      path: input.path ?? null,
      url: input.url ?? null,
      metadata: {
        ...(input.metadata ?? {}),
        importedAt: new Date().toISOString(),
        estimatedTokens: estimateTokens(redacted),
        redacted: wasRedacted,
      },
      embed: (t) => this.embed(t),
      pages: input.pages,
    });

    const source = await this.opts.backend.upsertSourceByHash({
      name: prepared.name,
      type: prepared.type,
      path: prepared.path,
      url: prepared.url,
      content: prepared.content,
      collectionName: collection ?? null,
      hash: prepared.hash,
      sizeBytes: Buffer.byteLength(prepared.content, 'utf-8'),
      metadata: prepared.metadata,
      chunks: prepared.chunks,
    });
    if (!source) {
      throw new KnowledgeError('STORE_FAILED', `Could not persist knowledge source '${prepared.name}'.`);
    }
    return {
      sourceId: source.id,
      sourceName: source.name,
      collectionName: collection ?? null,
      chunks: source.chunks.length,
      embedded: source.chunks.filter((c) => c.embedding.length > 0).length,
      type: source.type,
      tokens: estimateTokens(prepared.content),
      redacted: wasRedacted,
    };
  }

  /**
   * Re-extract and re-store a previously imported source by id. Sources with
   * a file path are re-read from disk; URL sources are re-fetched.
   */
  async refresh(id: string): Promise<KnownImportResult> {
    const source = await this.opts.backend.getSource(id);
    if (!source) throw new KnowledgeError('NOT_FOUND', `Knowledge source ${id} not found.`);
    if (source.path) return this.importFile(source.path, { collection: source.collectionName ?? undefined });
    if (source.url) return this.importUrl(source.url, { collection: source.collectionName ?? undefined });
    throw new KnowledgeError('NOT_REFRESHABLE', `Source ${id} has no local path or URL to re-read.`);
  }

  /**
   * Re-run embedding for chunks that have none (after configuring an embed
   * provider, or after a provider outage). If no provider is configured this
   * reports honestly that embedding stays unavailable.
   */
  async rebuildEmbeddings(): Promise<{ updated: number; stillWithoutEmbedding: number; vectorReady: boolean }> {
    const sources = await this.opts.backend.listSources();
    let updated = 0;
    let still = 0;
    let anyVector = false;
    for (const s of sources) {
      const missing = s.chunks.filter((c) => c.embedding.length === 0);
      if (missing.length === 0) {
        if (s.chunks.some((c) => c.embedding.length > 0)) anyVector = true;
        continue;
      }
      const rebuilt = await prepareSource({
        content: s.content ?? '',
        type: s.type,
        name: s.name,
        path: s.path,
        url: s.url,
        metadata: s.metadata,
        embed: (t) => this.embed(t),
      });
      if (rebuilt.chunks.some((c) => c.embedding.length > 0)) {
        await this.opts.backend.upsertSourceByHash({
          name: rebuilt.name,
          type: rebuilt.type,
          path: rebuilt.path,
          url: rebuilt.url,
          content: rebuilt.content,
          collectionName: s.collectionName,
          hash: rebuilt.hash,
          sizeBytes: Buffer.byteLength(rebuilt.content, 'utf-8'),
          metadata: rebuilt.metadata,
          chunks: rebuilt.chunks,
        });
        updated++;
        anyVector = true;
      } else {
        still += missing.length;
      }
    }
    return { updated, stillWithoutEmbedding: still, vectorReady: anyVector };
  }

  async search(query: string, opts: KnowledgeSearchOptions = {}): Promise<KnowledgeSearchHit[]> {
    const { hits, report } = await this.searchDetailed(query, opts);
    this.lastReport = report;
    return hits;
  }

  /**
   * Search with an honest retrieval report: which mode was actually used
   * (vector vs keyword), how many candidates were examined, and how much
   * context would be injected into a prompt.
   */
  async searchDetailed(query: string, opts: KnowledgeSearchOptions = {}): Promise<{ hits: KnowledgeSearchHit[]; report: KnowledgeRetrievalReport }> {
    const q = query.trim().toLowerCase();
    if (!q) return { hits: [], report: { query, mode: 'keyword', candidateChunks: 0, selectedChunks: 0, contextTokens: 0, vectorActive: false, keywordActive: false } };

    const sources = await this.opts.backend.listSources();
    const queryEmbedding = await this.embed(query);
    const vectorActive = queryEmbedding.length > 0;

    const hits: KnowledgeSearchHit[] = [];
    let candidateChunks = 0;

    for (const source of sources) {
      if (opts.collection && source.collectionName !== opts.collection) continue;
      if (opts.sourceId && source.id !== opts.sourceId) continue;
      for (const chunk of source.chunks) {
        candidateChunks++;
        const { score, mode } = scoreChunk(chunk.content, q, queryEmbedding, chunk.embedding);
        if (score <= 0) continue;
        hits.push({
          sourceId: source.id,
          sourceName: source.name,
          sourceType: source.type,
          sourcePath: source.path,
          sourceUrl: source.url,
          chunkIndex: chunk.chunkIndex,
          content: chunk.content,
          score,
          relevance: tierFor(score),
          mode,
          header: chunk.header,
          lineStart: chunk.lineStart,
          lineEnd: chunk.lineEnd,
          language: chunk.language,
          page: chunk.page ?? null,
          citation: citationFor(source.name, chunk.page, chunk.lineStart),
        });
      }
    }

    hits.sort((a, b) => b.score - a.score);
    let selected = hits;
    if (opts.minRelevance) {
      const rank = { high: 3, medium: 2, low: 1 } as const;
      const minRank = rank[opts.minRelevance];
      selected = selected.filter((h) => rank[h.relevance] >= minRank);
    }

    const limit = opts.limit ?? 10;
    selected = dedupeBySource(selected).slice(0, limit);

    let contextTokens = 0;
    const maxTokens = opts.tokenBudget ?? 8000;
    const finalHits: KnowledgeSearchHit[] = [];
    for (const h of selected) {
      const t = estimateTokens(h.content);
      if (contextTokens + t > maxTokens && finalHits.length > 0) break;
      contextTokens += t;
      finalHits.push(h);
    }

    const report: KnowledgeRetrievalReport = {
      query,
      mode: vectorActive ? 'vector' : 'keyword',
      candidateChunks,
      selectedChunks: finalHits.length,
      contextTokens,
      vectorActive,
      keywordActive: true,
    };
    return { hits: finalHits, report };
  }

  lastReport: KnowledgeRetrievalReport | null = null;

  async list(): Promise<{ id: string; name: string; type: string; path: string | null; url: string | null; collection: string | null; chunks: number; status: string; importedAt: string }[]> {
    const sources = await this.opts.backend.listSources();
    return sources.map((s) => ({
      id: s.id,
      name: s.name,
      type: s.type,
      path: s.path,
      url: s.url,
      collection: s.collectionName,
      chunks: s.chunks.length,
      status: s.status,
      importedAt: s.createdAt,
    }));
  }

  async inspect(id: string) {
    return this.opts.backend.getSource(id);
  }

  async delete(id: string): Promise<boolean> {
    return this.opts.backend.deleteSource(id);
  }

  async collections(): Promise<{ name: string; description: string | null; sources: number }[]> {
    const cols = await this.opts.backend.collections();
    const sources = await this.opts.backend.listSources();
    const byName = new Map<string, number>();
    for (const s of sources) {
      if (s.collectionName) byName.set(s.collectionName, (byName.get(s.collectionName) ?? 0) + 1);
    }
    return cols.map((c) => ({ name: c.name, description: c.description, sources: byName.get(c.name) ?? 0 }));
  }

  async stats(): Promise<KnowledgeStats> {
    const sources = await this.opts.backend.listSources();
    const chunks = sources.reduce((acc, s) => acc + s.chunks.length, 0);
    const embeddedChunks = sources.reduce((acc, s) => acc + s.chunks.filter((c) => c.embedding.length > 0).length, 0);
    const failed = sources.filter((s) => s.status === 'FAILED').length;
    const collections = (await this.opts.backend.collections()).length;
    return {
      sources: sources.length,
      chunks,
      embeddedChunks,
      collections,
      vectorReady: embeddedChunks > 0,
      keywordReady: sources.length > 0,
      failed,
    };
  }
}

function tokenize(s: string): string[] {
  return s.toLowerCase().match(/[\w\u00C0-\uFFFF]+/g) ?? [];
}

function scoreChunk(content: string, query: string, queryEmbedding: number[], chunkEmbedding: number[]): { score: number; mode: SearchMode } {
  const qTerms = tokenize(query);
  const contentLower = content.toLowerCase();
  let keywordScore = 0;
  for (const t of qTerms) {
    const count = contentLower.split(t).length - 1;
    if (count > 0) keywordScore += count;
  }
  if (keywordScore > 0 && qTerms.length > 0) {
    keywordScore = Math.ceil((keywordScore / qTerms.length) * 10);
  }

  let semanticScore = 0;
  let mode: SearchMode = 'keyword';
  if (queryEmbedding.length > 0 && chunkEmbedding.length === queryEmbedding.length) {
    const sim = cosine(queryEmbedding, chunkEmbedding);
    if (Number.isFinite(sim) && sim > 0) {
      semanticScore = Math.round(sim * 100);
      mode = 'vector';
      if (keywordScore > 0) mode = 'hybrid';
    }
  }

  const combined = Math.max(keywordScore, semanticScore);
  return { score: combined > 0 ? combined : 0, mode };
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function tierFor(score: number): RelevanceTier {
  if (score >= 35) return 'high';
  if (score >= 15) return 'medium';
  return 'low';
}

/** Keep the best hit per source so a single document does not crowd out others. */
function dedupeBySource(hits: KnowledgeSearchHit[]): KnowledgeSearchHit[] {
  const seen = new Set<string>();
  const out: KnowledgeSearchHit[] = [];
  for (const h of hits) {
    if (seen.has(h.sourceId)) continue;
    seen.add(h.sourceId);
    out.push(h);
  }
  return out;
}

/**
 * A citation ONLY when the real page/line is known. No page -> no citation;
 * guessing "page 10" would poison every answer that repeats it.
 */
function citationFor(sourceName: string, page: number | null | undefined, lineStart: number | null | undefined): string | null {
  if (typeof page === 'number' && page > 0) {
    return `${sourceName}, page ${page}`;
  }
  if (typeof lineStart === 'number' && lineStart > 0) {
    return `${sourceName}, line ${lineStart}`;
  }
  return null;
}