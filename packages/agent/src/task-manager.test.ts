import { describe, expect, it } from 'vitest';
import { TaskManager } from './task-manager';

const fresh = () => new TaskManager();

describe('TaskManager (Phase-4 tile: task store + state machine, §8-9/48-56/#8-9/#48)', () => {
  it('creates a QUEUED task scoped to a user', () => {
    const t = fresh().create({ userId: 'u1', goal: 'build hello' });
    expect(t.status).toBe('QUEUED');
    expect(t.userId).toBe('u1');
    expect(t.iterations).toBe(0);
    expect(t.maxIterations).toBeGreaterThan(0);
  });

  it('walks QUEUED -> RUNNING -> COMPLETED', () => {
    const tm = fresh();
    const t = tm.create({ userId: 'u1', goal: 'x' });
    const r = tm.transition(t.id, 'u1', 'RUNNING');
    expect(r.status).toBe('RUNNING');
    const c = tm.transition(t.id, 'u1', 'COMPLETED');
    expect(c.status).toBe('COMPLETED');
    expect(c.completedAt).toBeTruthy();
  });

  it('rejects an illegal QUEUED -> COMPLETED jump', () => {
    const tm = fresh();
    const t = tm.create({ userId: 'u1', goal: 'x' });
    expect(() => tm.transition(t.id, 'u1', 'COMPLETED')).toThrow(/ILLEGAL_TRANSITION/);
  });

  it('is user-scoped: another user cannot touch the task', () => {
    const tm = fresh();
    const t = tm.create({ userId: 'u1', goal: 'x' });
    expect(() => tm.transition(t.id, 'u2', 'RUNNING')).toThrow(/TASK_FORBIDDEN/);
  });

  it('enforces iteration limit and fails with the limit reason', () => {
    const tm = fresh();
    const t = tm.create({ userId: 'u1', goal: 'x', maxIterations: 2 });
    tm.transition(t.id, 'u1', 'RUNNING');
    tm.registerIteration(t.id, 'u1');
    const done = tm.registerIteration(t.id, 'u1');
    expect(done.status).toBe('FAILED');
    expect(done.error).toContain('ITERATION_LIMIT');
  });

  it('filters and lists by user', () => {
    const tm = fresh();
    tm.create({ userId: 'u1', goal: 'a' });
    tm.create({ userId: 'u2', goal: 'b' });
    expect(tm.listForUser('u1')).toHaveLength(1);
  });
});
