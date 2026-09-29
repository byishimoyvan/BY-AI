import type { DoctorCheck } from '@by-ai-lab/runtime';

const MARK: Record<DoctorCheck['status'], string> = {
  OK: '[OK]  ',
  WARN: '[WARN]',
  FAIL: '[FAIL]',
};

/** Plain-text doctor report for the desktop dialog. */
export function renderDoctorText(checks: DoctorCheck[]): string {
  return checks.map((c) => `${MARK[c.status]} ${c.label}: ${c.detail}`).join('\n');
}
