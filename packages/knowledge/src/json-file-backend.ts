import fs from 'fs';
import path from 'path';
import os from 'os';
import { randomUUID } from 'crypto';
import {
  KnowledgeBackend,
  KnowledgeBackendSourceInput,
  KnowledgeCollectionRecord,
  KnowledgeSourceRecord,
} from './types';

/**
 * File-backed knowledge backend: persists sources and chunks (including
 * embeddings) to a single JSON document on disk. Used by the runtime when
 * the database is offline so `byai learn` survives restarts. Writes are
 * atomic (tmp + rename).
 */
export class JsonFileKnowledgeBackend implements KnowledgeBackend {
  private sources: KnowledgeSourceRecord[] = [];
  private collectionList: KnowledgeCollectionRecord[] = [];
  private loaded = false;

  constructor(private filePath: string) {}

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
        if (raw && Array.isArray(raw.sources)) this.sources = raw.sources;
        if (raw && Array.isArray(raw.collections)) this.collectionList = raw.collections;
      }
    } catch {
      this.sources = [];
      this.collectionList = [];
    }
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = path.join(path.dirname(this.filePath), `.knowledge-${randomUUID()}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify({ collections: this.collectionList, sources: this.sources }), 'utf-8');
    fs.renameSync(tmp, this.filePath);
  }

  async ensureCollection(name: string, description?: string): Promise<void> {
    this.ensureLoaded();
    if (!this.collectionList.some((c) => c.name === name)) {
      this.collectionList.push({ name, description: description ?? null });
      this.persist();
    }
  }

  async createSource(input: KnowledgeBackendSourceInput): Promise<KnowledgeSourceRecord> {
    this.ensureLoaded();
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
    this.sources.push(rec);
    this.persist();
    return rec;
  }

  async upsertSourceByHash(input: KnowledgeBackendSourceInput): Promise<KnowledgeSourceRecord | null> {
    this.ensureLoaded();
    const existing = this.sources.find(
      (s) => s.hash === input.hash && s.name === input.name && (s.collectionName ?? null) === (input.collectionName ?? null)
    );
    if (!existing) return this.createSource(input);
    const now = new Date().toISOString();
    const rec: KnowledgeSourceRecord = {
      ...existing,
      ...input,
      id: existing.id,
      status: 'UPDATED',
      metadata: input.metadata ?? existing.metadata ?? {},
      createdAt: existing.createdAt,
      updatedAt: now,
    } as KnowledgeSourceRecord;
    const idx = this.sources.findIndex((s) => s.id === existing.id);
    this.sources[idx] = rec;
    this.persist();
    return rec;
  }

  async listSources(): Promise<KnowledgeSourceRecord[]> {
    this.ensureLoaded();
    return [...this.sources].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getSource(id: string): Promise<KnowledgeSourceRecord | null> {
    this.ensureLoaded();
    return this.sources.find((s) => s.id === id) ?? null;
  }

  async deleteSource(id: string): Promise<boolean> {
    this.ensureLoaded();
    const before = this.sources.length;
    this.sources = this.sources.filter((s) => s.id !== id);
    if (this.sources.length !== before) {
      this.persist();
      return true;
    }
    return false;
  }

  async collections(): Promise<KnowledgeCollectionRecord[]> {
    this.ensureLoaded();
    return [...this.collectionList];
  }
}

export function tmpKnowledgeFile(prefix = 'byai-kn-'): string {
  return path.join(os.tmpdir(), `${prefix}${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
}