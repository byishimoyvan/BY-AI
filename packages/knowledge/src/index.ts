import { AIProvider } from '@by-ai-lab/ai';
import { KnowledgeService } from './knowledge-service';
import { InMemoryKnowledgeBackend } from './in-memory-backend';
import { DatabaseKnowledgeBackend } from './database-backend';
import type { KnowledgeBackend } from './types';

export { KnowledgeService, KnowledgeError } from './knowledge-service';
export type { KnowledgeServiceOptions, ImportOptions, KnownImportResult, ImportBatchResult } from './knowledge-service';
export { InMemoryKnowledgeBackend } from './in-memory-backend';
export { DatabaseKnowledgeBackend } from './database-backend';
export { JsonFileKnowledgeBackend, tmpKnowledgeFile } from './json-file-backend';
export { chunkText, estimateTokens } from './chunker';
export { extractText, extractTextFromBuffer, ExtractError } from './extract';
export { prepareSource, scanCodeSymbols, languageFor } from './ingest';
export { walkDirectory, isSecretLike, isSupportedExt } from './dir-ingest';
export { fetchUrl, extractHtml, validateUrl, UrlIngestError, isBlockedHost } from './url-ingest';
export { buildProjectIndex, renderProjectIndexMarkdown } from './project-index';
export type { ProjectIndexResult } from './project-index';
export type {
  KnowledgeBackend,
  KnowledgeSourceRecord,
  KnowledgeChunkRecord,
  KnowledgeCollectionRecord,
  KnowledgeStats,
  KnowledgeSearchHit,
  KnowledgeSearchOptions,
  KnowledgeRetrievalReport,
  KnowledgeSourceStatus,
  SearchMode,
  RelevanceTier,
} from './types';

export function createKnowledgeService(opts: {
  db?: any;
  backend?: KnowledgeBackend;
  provider?: AIProvider;
  defaultCollection?: string;
}): KnowledgeService {
  const backend = opts.backend ?? (opts.db ? new DatabaseKnowledgeBackend(opts.db) : new InMemoryKnowledgeBackend());
  return new KnowledgeService({
    backend,
    ...(opts.provider ? { provider: opts.provider } : {}),
    ...(opts.defaultCollection ? { defaultCollection: opts.defaultCollection } : {}),
  });
}