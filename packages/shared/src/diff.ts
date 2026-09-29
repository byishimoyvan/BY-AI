/**
 * Minimal, dependency-free unified diff generator used for agent change sets.
 * Computes a real line diff between two strings; used to preview/review what
 * the agent will write before it is approved. New files diff against "".
 * Lives in shared so both tools (filesystem.write change-set preview) and the
 * agent (change-set recording) can use it without a dependency cycle.
 */
export function createDiff(oldText: string, newText: string, label = ''): string {
  const oldLines = oldText.length ? oldText.split(/\r?\n/) : [];
  const newLines = newText.length ? newText.split(/\r?\n/) : [];

  if (oldText === newText) return '(no content change)';
  if (oldLines.length === 1 && oldLines[0] === '' && newLines.length === 1 && newLines[0] === '') {
    return '(no content change)';
  }

  const out: string[] = [];
  if (label) out.push(`--- a/${label}`);
  out.push(`+++ b/${label}`);
  if (!oldText.length) out.push('(new file)');

  // Longest-common-subsequence based line alignment.
  const n = oldLines.length;
  const m = newLines.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = oldLines[i] === newLines[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const walk = (i: number, j: number) => {
    if (i < n && j < m && oldLines[i] === newLines[j]) {
      out.push(` ${oldLines[i]}`);
      walk(i + 1, j + 1);
    } else if (j < m && (i === n || lcs[i][j + 1] >= lcs[i + 1][j])) {
      out.push(`+${newLines[j]}`);
      walk(i, j + 1);
    } else if (i < n) {
      out.push(`-${oldLines[i]}`);
      walk(i + 1, j);
    }
  };
  walk(0, 0);
  return out.join('\n');
}