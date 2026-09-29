import { describe, it, expect } from 'vitest';
import { createDiff } from './diff';

describe('createDiff', () => {
  it('reports no change for identical content', () => {
    expect(createDiff('a\nb\nc', 'a\nb\nc', 'x.js')).toContain('no content change');
  });

  it('produces a unified-style diff with +/- lines', () => {
    const d = createDiff('line1\nline2\n', 'line1\nchanged\nline2\n', 'x.js');
    expect(d).toContain('--- a/x.js');
    expect(d).toContain('+++ b/x.js');
    expect(d).toContain('+changed');
    expect(d).toContain(' line1');
  });

  it('marks a brand-new file', () => {
    const d = createDiff('', 'const x = 1;\n', 'new.js');
    expect(d).toContain('+const x = 1;');
  });

  it('produces a deletion when old content shrinks', () => {
    const d = createDiff('keep\nremove\nend', 'keep\nend');
    expect(d).toContain('-remove');
    expect(d).toContain(' keep');
  });
});