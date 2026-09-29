import { describe, expect, it } from 'vitest';
import { PortManager, PortAllocation } from './port-manager';

describe('PortManager (Phase-4 tile: port allocation, §15-18/56-59)', () => {
  it('allocates the preferred free port', async () => {
    const pm = new PortManager();
    pm['allocations'].clear();
    const alloc = await pm.book({ service: 'dev-server', projectId: 'p1', prefer: 3011 });
    expect(alloc.port).toBe(3011);
    expect(alloc.status).toBe('ALLOCATED');
    expect(alloc.service).toBe('dev-server');
  });

  it('does not allocate a port that is already owned by BY AI', async () => {
    const pm = new PortManager();
    pm['allocations'].clear();
    await pm.book({ service: 's1', prefer: 3012 });
    await expect(pm.book({ service: 's2', prefer: 3012 })).rejects.toThrow(/PORT_IN_USE/);
  });

  it('never takes a port already bound by another app (foreign owner)', async () => {
    const srv = await new Promise<import('net').Server>((resolve) => {
      const s = require('net').createServer();
      s.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const port = (srv.address() as import('net').AddressInfo).port;
      const pm = new PortManager();
      pm['allocations'].clear();
      await expect(pm.book({ service: 's', prefer: port })).rejects.toThrow(/PORT_IN_USE/);
    } finally {
      srv.close();
    }
  });

  it('scans a range to find a free port', async () => {
    const pm = new PortManager();
    pm['allocations'].clear();
    await pm.book({ service: 'a', prefer: 3100 });
    const alloc = await pm.book({ service: 'b', range: [3100, 3102] });
    expect(alloc.port).not.toBe(3100);
  });

  it('releases and marks as RELEASED with timestamps', async () => {
    const pm = new PortManager();
    pm['allocations'].clear();
    const alloc = await pm.book({ service: 's', prefer: 3020 });
    const released = await (pm as { release: (p: number) => Promise<PortAllocation | null> }).release(3020);
    expect(released?.status).toBe('RELEASED');
    expect(released?.releasedAt).toBeTruthy();
    expect(alloc.port).toBe(3020);
  });
});
