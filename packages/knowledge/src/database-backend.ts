import { PrismaClient } from '@by-ai-lab/database';
import {
  KnowledgeBackend,
  KnowledgeBackendSourceInput,
  KnowledgeCollectionRecord,
  KnowledgeSourceRecord,
  KnowledgeSourceStatus,
} from './types';

/**
 * Prisma/Postgres-backed knowledge backend using the existing
 * KnowledgeCollection / KnowledgeSource / KnowledgeChunk models.
 */
export class DatabaseKnowledgeBackend implements KnowledgeBackend {
  constructor(private db: PrismaClient) {}

  async ensureCollection(name: string, description?: string): Promise<void> {
    await this.db.knowledgeCollection.upsert({
      where: { name },
      create: { name, description },
      update: {},
    });
  }

  async createSource(input: KnowledgeBackendSourceInput): Promise<KnowledgeSourceRecord> {
    const row = await this.db.knowledgeSource.create({
      data: {
        name: input.name,
        type: input.type,
        path: input.path,
        url: input.url,
        content: input.content,
        status: input.status ?? 'READY',
        hash: input.hash,
        sizeBytes: input.sizeBytes,
        error: input.error ?? null,
        metadata: (input.metadata ?? {}) as object,
        collection: input.collectionName
          ? { connect: { name: input.collectionName } }
          : undefined,
        chunks: {
          create: input.chunks.map((c) => ({
            chunkIndex: c.chunkIndex,
            content: c.content,
            embedding: c.embedding,
            page: c.page,
            lineStart: c.lineStart,
            lineEnd: c.lineEnd,
            header: c.header,
            language: c.language,
            metadata: {},
          })),
        },
      },
      include: { chunks: true, collection: true },
    });

    return this.toRecord(row as any);
  }

  async upsertSourceByHash(input: KnowledgeBackendSourceInput): Promise<KnowledgeSourceRecord | null> {
    const existing = await this.db.knowledgeSource.findFirst({
      where: { hash: input.hash, name: input.name, ...(input.collectionName ? { collection: { name: input.collectionName } } : {}) },
      include: { collection: { select: { name: true } } },
    });
    if (!existing) return this.createSource(input);

    await this.db.knowledgeChunk.deleteMany({ where: { sourceId: existing.id } });
    const row = await this.db.knowledgeSource.update({
      where: { id: existing.id },
      data: {
        type: input.type,
        path: input.path,
        url: input.url,
        content: input.content,
        status: 'UPDATED',
        hash: input.hash,
        sizeBytes: input.sizeBytes,
        error: null,
        metadata: (input.metadata ?? {}) as object,
        chunks: {
          create: input.chunks.map((c) => ({
            chunkIndex: c.chunkIndex,
            content: c.content,
            embedding: c.embedding,
            page: c.page,
            lineStart: c.lineStart,
            lineEnd: c.lineEnd,
            header: c.header,
            language: c.language,
            metadata: {},
          })),
        },
      },
      include: { chunks: true, collection: true },
    });
    return this.toRecord(row as any);
  }

  async listSources(): Promise<KnowledgeSourceRecord[]> {
    const rows = await this.db.knowledgeSource.findMany({
      include: { collection: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => this.toRecord(r as any));
  }

  async getSource(id: string): Promise<KnowledgeSourceRecord | null> {
    const row = await this.db.knowledgeSource.findUnique({
      where: { id },
      include: { chunks: { orderBy: { chunkIndex: 'asc' } }, collection: { select: { name: true } } },
    });
    if (!row) return null;
    return this.toRecord(row as any);
  }

  async deleteSource(id: string): Promise<boolean> {
    try {
      await this.db.knowledgeSource.delete({ where: { id } });
      return true;
    } catch {
      return false;
    }
  }

  async collections(): Promise<KnowledgeCollectionRecord[]> {
    const rows = await this.db.knowledgeCollection.findMany({ orderBy: { createdAt: 'asc' } });
    return rows.map((r) => ({ name: r.name, description: r.description }));
  }

  private toRecord(row: {
    id: string;
    name: string;
    type: string;
    path: string | null;
    url: string | null;
    content: string | null;
    status: KnowledgeSourceStatus;
    hash: string;
    sizeBytes: number;
    error: string | null;
    metadata: unknown;
    createdAt: Date;
    updatedAt: Date;
    collection: { name: string } | null;
    chunks?: {
      content: string;
      embedding: number[];
      chunkIndex: number;
      page: number | null;
      lineStart: number | null;
      lineEnd: number | null;
      header: string | null;
      language: string | null;
    }[];
  }): KnowledgeSourceRecord {
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      path: row.path,
      url: row.url,
      content: row.content,
      collectionName: row.collection?.name ?? null,
      status: row.status,
      hash: row.hash,
      sizeBytes: row.sizeBytes,
      error: row.error,
      metadata: (row.metadata as Record<string, unknown>) ?? {},
      chunks: (row.chunks ?? []).map((c) => ({
        content: c.content,
        embedding: Array.isArray(c.embedding) ? c.embedding : [],
        chunkIndex: c.chunkIndex,
        page: c.page,
        lineStart: c.lineStart,
        lineEnd: c.lineEnd,
        header: c.header,
        language: c.language,
        metadata: {},
      })),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}