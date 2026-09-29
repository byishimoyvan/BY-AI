export type KnowledgeSourceStatus = 'PENDING' | 'PROCESSING' | 'READY' | 'FAILED' | 'UPDATED';

export type SearchMode = 'vector' | 'keyword' | 'hybrid';

export interface KnowledgeChunkRecord {
  content: string;
  embedding: number[];
  chunkIndex: number;
  page?: number | null;
  lineStart?: number | null;
  lineEnd?: number | null;
  header?: string | null;
  language?: string | null;
  metadata: Record<string, unknown>;
}

export interface KnowledgeSourceRecord {
  id: string;
  name: string;
  type: string;
  path: string | null;
  url: string | null;
  content: string | null;
  collectionName: string | null;
  status: KnowledgeSourceStatus;
  hash: string;
  sizeBytes: number;
  error: string | null;
  metadata: Record<string, unknown>;
  chunks: KnowledgeChunkRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeCollectionRecord {
  name: string;
  description: string | null;
}

export interface KnowledgeBackendSourceInput {
  name: string;
  type: string;
  path?: string | null;
  url?: string | null;
  content: string | null;
  collectionName?: string | null;
  status?: KnowledgeSourceStatus;
  hash: string;
  sizeBytes: number;
  error?: string | null;
  metadata?: Record<string, unknown>;
  chunks: KnowledgeChunkRecord[];
}

export interface KnowledgeBackend {
  ensureCollection(name: string, description?: string): Promise<void>;
  createSource(input: KnowledgeBackendSourceInput): Promise<KnowledgeSourceRecord>;
  listSources(): Promise<KnowledgeSourceRecord[]>;
  getSource(id: string): Promise<KnowledgeSourceRecord | null>;
  upsertSourceByHash(input: KnowledgeBackendSourceInput): Promise<KnowledgeSourceRecord | null>;
  deleteSource(id: string): Promise<boolean>;
  collections(): Promise<KnowledgeCollectionRecord[]>;
}

export interface KnowledgeStats {
  sources: number;
  chunks: number;
  embeddedChunks: number;
  collections: number;
  vectorReady: boolean;
  keywordReady: boolean;
  failed: number;
}

export type RelevanceTier = 'high' | 'medium' | 'low';

export interface KnowledgeSearchHit {
  sourceId: string;
  sourceName: string;
  sourceType: string;
  sourcePath: string | null;
  sourceUrl: string | null;
  chunkIndex: number;
  content: string;
  score: number;
  relevance: RelevanceTier;
  mode: SearchMode;
  header?: string | null;
  lineStart?: number | null;
  lineEnd?: number | null;
  language?: string | null;
  /** Real page number (PDF sources only). Absent/null = page unknown; never fabricated. */
  page?: number | null;
  /** Ready-made citation string, or null when no precise citation is possible. */
  citation?: string | null;
}

export interface KnowledgeSearchOptions {
  limit?: number;
  collection?: string;
  sourceId?: string;
  minRelevance?: RelevanceTier;
  tokenBudget?: number;
}

export type KnowledgeRetrievalMode = 'vector' | 'keyword' | 'hybrid';

export interface KnowledgeRetrievalReport {
  query: string;
  mode: KnowledgeRetrievalMode;
  candidateChunks: number;
  selectedChunks: number;
  contextTokens: number;
  vectorActive: boolean;
  keywordActive: boolean;
}