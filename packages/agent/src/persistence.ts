import { randomUUID } from 'crypto';

/**
 * Minimal persistence surface AgentRunner needs. The Prisma/postgres client
 * satisfies this interface structurally; MemoryAgentPersistence satisfies it
 * in memory when the database is offline so the agent still runs locally.
 * Persisting to a database is optional — the agent must never crash because
 * persistence is unavailable.
 */
export interface AgentPersistence {
  activityLog: {
    create(p: { data: Record<string, unknown> }): Promise<unknown>;
  };
  agentTask: {
    findAll?(p?: { where?: Record<string, unknown>; skip?: number; take?: number; orderBy?: unknown }): Promise<Array<Record<string, unknown>>>;
    findUnique(p: { where: { id: string } }): Promise<{ id: string } | null>;
    update(p: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown>;
    create(p: { data: Record<string, unknown> }): Promise<unknown>;
  };
  agentMessage: {
    findMany(p: {
      where: { sessionId: string };
      orderBy: { createdAt: 'asc' };
      take: number;
    }): Promise<Array<{ role: string; content: string; toolCalls?: unknown }>>;
  };
}

interface MemoryAgentPersistenceOptions {
  /** Called for every activity event when the database is unavailable. */
  onActivity?: (entry: { action: string; status: string; approved: boolean; duration: number; tool: string }) => void;
}

/**
 * In-memory AgentPersistence used when the database is offline. Tasks and
 * history live for the lifetime of the process only; activity events are
 * forwarded to a sink (e.g. the runtime logger) so nothing is silently lost.
 */
export class MemoryAgentPersistence implements AgentPersistence {
  activityLog = {
    create: async (p: { data: Record<string, unknown> }): Promise<unknown> => {
      const data = p.data as { action?: unknown; status?: unknown; approved?: unknown; duration?: unknown; tool?: unknown };
      this.opts.onActivity?.({
        action: String(data.action ?? 'tool.success'),
        status: String(data.status ?? 'success'),
        approved: data.approved === true,
        duration: Number(data.duration ?? 0),
        tool: String(data.tool ?? ''),
      });
      return { id: randomUUID() };
    },
  };

  agentTask = {
    findUnique: async (p: { where: { id: string } }): Promise<{ id: string } | null> =>
      this.tasks.get(p.where.id) ?? null,
    update: async (p: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown> => {
      const existing = this.tasks.get(p.where.id);
      const next = { ...(existing ?? { id: p.where.id }), ...p.data };
      this.tasks.set(p.where.id, next);
      return next;
    },
    create: async (p: { data: Record<string, unknown> }): Promise<unknown> => {
      const id = String((p.data as { id?: string }).id ?? randomUUID());
      this.tasks.set(id, { ...p.data, id });
      return this.tasks.get(id);
    },
  };

  agentMessage = {
    findMany: async (): Promise<Array<{ role: string; content: string; toolCalls?: unknown }>> => [],
  };

  private tasks = new Map<string, { id: string }>();

  constructor(private readonly opts: MemoryAgentPersistenceOptions = {}) {}

  /** In-memory task rows (used by tests/offline CLI when listing). */
  listTasks(): Array<Record<string, unknown>> {
    return [...this.tasks.values()];
  }
}