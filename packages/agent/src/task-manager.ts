export type TaskStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'WAITING_APPROVAL'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export interface AgentTaskInput {
  userId: string;
  projectId?: string | null;
  goal: string;
  initialStatus?: TaskStatus;
  maxIterations?: number;
}

export interface AgentTask {
  id: string;
  userId: string;
  projectId: string | null;
  goal: string;
  status: TaskStatus;
  iterations: number;
  maxIterations: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  error: string | null;
}

const ALLOWED_NEXT: Record<TaskStatus, TaskStatus[]> = {
  QUEUED: ['RUNNING', 'CANCELLED'],
  RUNNING: ['WAITING_APPROVAL', 'COMPLETED', 'FAILED', 'CANCELLED'],
  WAITING_APPROVAL: ['RUNNING'],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: [],
};

export class TaskManager {
  private tasks = new Map<string, AgentTask>();
  private seq = 0;

  create(input: AgentTaskInput): AgentTask {
    if (!input.userId) throw Object.assign(new Error('USER_REQUIRED'), { code: 'USER_REQUIRED' });
    if (!input.goal.trim()) throw Object.assign(new Error('GOAL_REQUIRED'), { code: 'GOAL_REQUIRED' });
    const id = `task_${++this.seq}`;
    const now = new Date().toISOString();
    const task: AgentTask = {
      id,
      userId: input.userId,
      projectId: input.projectId ?? null,
      goal: input.goal.trim(),
      status: input.initialStatus ?? 'QUEUED',
      iterations: 0,
      maxIterations: input.maxIterations ?? 20,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      error: null,
    };
    this.tasks.set(id, task);
    return task;
  }

  private get(id: string, userId: string): AgentTask {
    const task = this.tasks.get(id);
    if (!task) throw Object.assign(new Error(`TASK_NOT_FOUND:${id}`), { code: 'TASK_NOT_FOUND' });
    if (task.userId !== userId) throw Object.assign(new Error(`TASK_FORBIDDEN:${id}`), { code: 'TASK_FORBIDDEN' });
    return task;
  }

  getOrThrow(id: string, userId: string): AgentTask {
    return this.get(id, userId);
  }

  listForUser(userId: string, opts: { projectId?: string | null; status?: TaskStatus; limit?: number } = {}): AgentTask[] {
    return Array.from(this.tasks.values())
      .filter((t) => t.userId === userId)
      .filter((t) => (opts.projectId === undefined ? true : t.projectId === opts.projectId))
      .filter((t) => (opts.status ? t.status === opts.status : true))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, opts.limit ?? 100);
  }

  transition(id: string, userId: string, next: TaskStatus, opts: { error?: string } = {}): AgentTask {
    const task = this.get(id, userId);
    const allowed = ALLOWED_NEXT[task.status];
    if (!allowed.includes(next)) {
      throw Object.assign(new Error(`ILLEGAL_TRANSITION:${task.status}->${next}`), {
        code: 'ILLEGAL_TRANSITION',
      });
    }
    const updated: AgentTask = {
      ...task,
      status: next,
      updatedAt: new Date().toISOString(),
      completedAt: next === 'COMPLETED' || next === 'FAILED' || next === 'CANCELLED' ? new Date().toISOString() : null,
      error: opts.error ?? task.error,
    };
    this.tasks.set(id, updated);
    return updated;
  }

  registerIteration(id: string, userId: string): AgentTask {
    const task = this.get(id, userId);
    if (task.status !== 'RUNNING') {
      throw Object.assign(new Error(`NOT_RUNNING:${id}`), { code: 'NOT_RUNNING' });
    }
    const iterations = task.iterations + 1;
    const updated: AgentTask = { ...task, iterations, updatedAt: new Date().toISOString() };
    if (iterations >= task.maxIterations) {
      const done = this.transition(id, userId, 'FAILED', { error: `ITERATION_LIMIT:${task.maxIterations}` });
      this.tasks.set(id, done);
      return done;
    }
    this.tasks.set(id, updated);
    return updated;
  }
}
