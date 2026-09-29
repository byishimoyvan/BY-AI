import { describe, it, expect } from 'vitest';
import {
  PriorityQueue,
  RequestController,
  withTimeout,
  TimeoutError,
  CancelledError,
  priorityRank,
  PRIORITY_ORDER,
} from './lifecycle';

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe('PriorityQueue: slots are never leaked', () => {
  // Regression: `running` was a Map keyed by an optional caller-supplied id that
  // was populated at submit time and never cleared. Passing an id permanently
  // consumed concurrency and every later task hung forever.
  it('a task submitted with an id does not consume a slot forever', async () => {
    const q = new PriorityQueue(1);
    const first = await q.submit('P1', async () => 'first', 'id-1');
    expect(first).toBe('first');
    expect(q.stats.running).toBe(0);

    const second = await q.submit('P1', async () => 'second', 'id-2');
    expect(second).toBe('second');
    expect(q.stats.running).toBe(0);
  });

  it('a task that rejects frees its slot and the queue keeps draining', async () => {
    const q = new PriorityQueue(1);
    const failing = q.submit('P1', async () => {
      throw new Error('boom');
    });
    await expect(failing).rejects.toThrow('boom');
    expect(q.stats.running).toBe(0);

    await expect(q.submit('P1', async () => 'after')).resolves.toBe('after');
  });

  it('a task that throws synchronously frees its slot', async () => {
    const q = new PriorityQueue(1);
    const bad = q.submit('P1', () => {
      throw new Error('sync-throw');
    });
    await expect(bad).rejects.toThrow('sync-throw');
    expect(q.stats.running).toBe(0);
    await expect(q.submit('P1', async () => 'ok')).resolves.toBe('ok');
  });
});

describe('PriorityQueue: strict priority, FIFO within a band', () => {
  it('a P0 submitted behind waiting P5 work still runs next', async () => {
    const q = new PriorityQueue(1);
    const order: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });

    // Occupy the single slot and wait until it is genuinely running.
    const running = q.submit('P1', async () => {
      await gate;
      order.push('running');
      return 'running';
    });
    await tick();

    // Queue lower-priority work first, then a P0. The P0 must overtake the P5.
    const p5 = q.submit('P5', async () => {
      order.push('p5');
      return 'p5';
    });
    const p0 = q.submit('P0', async () => {
      order.push('p0');
      return 'p0';
    });
    const p5b = q.submit('P5', async () => {
      order.push('p5b');
      return 'p5b';
    });

    await tick();
    expect(order, 'nothing may start while the only slot is busy').toEqual([]);
    release();
    await Promise.all([running, p0, p5, p5b]);

    expect(order).toEqual(['running', 'p0', 'p5', 'p5b']);
  });

  it('honours the concurrency limit', async () => {
    const q = new PriorityQueue(2);
    let live = 0;
    let peak = 0;
    const task = async () => {
      live += 1;
      peak = Math.max(peak, live);
      await tick(5);
      live -= 1;
      return live;
    };
    await Promise.all(Array.from({ length: 6 }, () => q.submit('P2', task)));
    expect(peak).toBe(2);
    expect(q.stats.pending).toBe(0);
    expect(q.stats.running).toBe(0);
  });

  it('priorityRank orders P0 first and P5 last', () => {
    const ranks = PRIORITY_ORDER.map(priorityRank);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(priorityRank('P0')).toBeLessThan(priorityRank('P5'));
  });
});

describe('RequestController: real cancellation', () => {
  it('cancel aborts the signal so real work stops', () => {
    const c = new RequestController('r1');
    expect(c.signal.aborted).toBe(false);
    c.cancel('user');
    expect(c.signal.aborted).toBe(true);
    expect(c.outcome).toBe('CANCELLED');
  });

  it('a timeout is reported as TIMEOUT, never CANCELLED', () => {
    const c = new RequestController('r2');
    c.cancel('timeout');
    expect(c.outcome).toBe('TIMEOUT');
    expect(c.signal.aborted).toBe(true);
  });

  it('running cleanups happen on cancel and cannot be blocked by a thrower', () => {
    const c = new RequestController('r3');
    let secondRan = false;
    c.onCancel(() => {
      throw new Error('cleanup blew up');
    });
    c.onCancel(() => {
      secondRan = true;
    });
    c.cancel('user');
    expect(secondRan).toBe(true);
  });

  it('the first outcome wins and later cancels are no-ops', () => {
    const c = new RequestController('r4');
    expect(c.cancel('user')).toBe('CANCELLED');
    expect(c.cancel('timeout')).toBe('CANCELLED');
  });
});

describe('withTimeout: a hang becomes a defined outcome', () => {
  it('a never-resolving task is reported as a timeout, not a hang', async () => {
    const never = new Promise<never>(() => undefined);
    await expect(withTimeout('slow', 20, () => never)).rejects.toBeInstanceOf(TimeoutError);
  });

  it('a genuine failure is surfaced as itself, not as a timeout', async () => {
    await expect(
      withTimeout('fast', 5_000, async () => {
        throw new Error('real failure');
      })
    ).rejects.toThrow('real failure');
  });

  it('an inner rejection on abort is reported as the real reason', async () => {
    // The work rejects *because* it was cancelled. That must not mask the
    // timeout, or the user sees a bare "aborted" instead of a timeout.
    await expect(
      withTimeout('slow', 20, async (c) => {
        c.signal.addEventListener('abort', () => undefined);
        return new Promise<never>((_resolve, reject) => {
          c.signal.addEventListener('abort', () => reject(new Error('aborted')));
        });
      })
    ).rejects.toBeInstanceOf(TimeoutError);
  });

  it('a successful task resolves and disarms the timer', async () => {
    await expect(withTimeout('fast', 5_000, async () => 'done')).resolves.toBe('done');
  });

  it('an outer controller cancel becomes CancelledError, not a hang', async () => {
    // This is exactly how the pipeline wires it: the outer controller's cancel
    // handler cancels the inner one, so the real reason survives.
    const outer = new RequestController('r5');
    const p = withTimeout('slow', 10_000, async (ctl) => {
      outer.onCancel(() => ctl.cancel());
      return new Promise<never>(() => undefined);
    });
    outer.cancel('user');
    await expect(p).rejects.toBeInstanceOf(CancelledError);
  });
});
