import { randomUUID } from 'crypto';
import {
  KnowledgeBackend,
  KnowledgeBackendSourceInput,
  KnowledgeCollectionRecord,
  KnowledgeSourceRecord,
} from './types';

/**
 * In-memory knowledge backend used when the database is offline (or in
 * tests). Same interface and semantics as the database backend.
 */
export class InMemoryKnowledgeBackend implements KnowledgeBackend {
  private sources = new Map<string, KnowledgeSourceRecord>();
  private collectionMap = new Map<string, KnowledgeCollectionRecord>();

  async ensureCollection(name: string, description?: string): Promise<void> {
    if (!this.collectionMap.has(name)) {
      this.collectionMap.set(name, { name, description: description ?? null });
    }
  }

  async createSource(input: KnowledgeBackendSourceInput): Promise<KnowledgeSourceRecord> {
    const now = new Date().toISOString();
    const rec: KnowledgeSourceRecord = {
      id: randomUUID(),
      name: input.name,
      type: input.type,
      path: input.path ?? null,
      url: input.url ?? null,
      content: input.content,
      collectionName: input.collectionName ?? null,
      status: input.status ?? 'READY',
      hash: input.hash,
      sizeBytes: input.sizeBytes,
      error: input.error ?? null,
      metadata: input.metadata ?? {},
      chunks: input.chunks,
      createdAt: now,
      updatedAt: now,
    };
    this.sources.set(rec.id, rec);
    return rec;
  }

  async upsertSourceByHash(input: KnowledgeBackendSourceInput): Promise<KnowledgeSourceRecord | null> {
    const existing = Array.from(this.sources.values()).find(
      (s) => s.hash === input.hash && s.name === input.name && (s.collectionName ?? null) === (input.collectionName ?? null)
    );
    if (!existing) return this.createSource(input);
    const now = new Date().toISOString();
    const rec: KnowledgeSourceRecord = {
      ...existing,
      ...input,
      id: existing.id,
      status: 'UPDATED',
      createdAt: existing.createdAt,
      updatedAt: now,
    } as KnowledgeSourceRecord;
    this.sources.set(rec.id, rec);
    return rec;
  }

  async listSources(): Promise<KnowledgeSourceRecord[]> {
    return Array.from(this.sources.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getSource(id: string): Promise<KnowledgeSourceRecord | null> {
    return this.sources.get(id) ?? null;
  }

  async deleteSource(id: string): Promise<boolean> {
    return this.sources.delete(id);
  }

  async collections(): Promise<KnowledgeCollectionRecord[]> {
    return Array.from(this.collectionMap.values());
  }
}