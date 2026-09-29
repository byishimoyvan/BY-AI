import { describe, it, expect } from 'vitest';
import { ClapDetector, ClapEvent } from './clap-detector';

function frame(value: number, size: number): Int16Array {
  const f = new Int16Array(size);
  f.fill(value);
  return f;
}

const OPTS = { sampleRate: 16000, frameSize: 160, burstThreshold: 0.15, minGapMs: 90 };

describe('ClapDetector', () => {
  it('stays silent for pure silence', () => {
    const d = new ClapDetector(OPTS);
    for (let i = 0; i < 20; i++) expect(d.feed(frame(0, 160))).toEqual([]);
    expect(d.hits).toBe(0);
  });

  it('fires double_clap on two real bursts with a real quiet gap', () => {
    const d = new ClapDetector(OPTS);
    const events: ClapEvent[] = [];
    events.push(...d.feed(frame(9000, 160)));
    events.push(...d.feed(frame(0, 160)));
    events.push(...d.feed(frame(0, 160)));
    events.push(...d.feed(frame(9000, 160)));
    for (let i = 0; i < 12; i++) events.push(...d.feed(frame(0, 160)));
    const dc = events.filter((e) => e.kind === 'double_clap');
    expect(dc).toHaveLength(1);
    expect(dc[0].hits).toBe(2);
  });

  it('does not fire a double_clap for a single burst', () => {
    const d = new ClapDetector(OPTS);
    const events: ClapEvent[] = [];
    events.push(...d.feed(frame(9000, 160)));
    for (let i = 0; i < 10; i++) events.push(...d.feed(frame(0, 160)));
    expect(events.filter((e) => e.kind === 'double_clap')).toHaveLength(0);
  });

  it('does not fire when bursts have no quiet gap between them', () => {
    const d = new ClapDetector(OPTS);
    const events: ClapEvent[] = [];
    for (let i = 0; i < 8; i++) events.push(...d.feed(frame(9000, 160)));
    expect(events.filter((e) => e.kind === 'double_clap')).toHaveLength(0);
  });

  it('reset clears all state', () => {
    const d = new ClapDetector(OPTS);
    d.feed(frame(9000, 160));
    d.feed(frame(0, 160));
    d.feed(frame(9000, 160));
    d.reset();
    expect(d.hits).toBe(0);
    expect(d.timeMs).toBe(0);
    expect(d.firstBurstMs).toBe(0);
  });
});
