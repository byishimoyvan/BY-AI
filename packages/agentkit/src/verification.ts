import { VerificationCheck, VerificationReport } from './types';
import { ProcessRunner } from './process-runner';
import { WorkspaceGuard } from './workspace-guard';
import fs from 'fs/promises';

/**
 * Sections 24–25 — Verification engine.
 *
 * NO FALSE SUCCESS. Every verification method returns a real PASS/FAIL with
 * evidence. If nothing was verifiable the verdict is UNVERIFIED, never a
 * success. The engine never runs a command that is not on the allowlist.
 */
export class VerificationEngine {
  constructor(
    private readonly guard: WorkspaceGuard,
    private readonly runner: ProcessRunner
  ) {}

  async verifyAll(
    checks: Array<{ name: string; kind: 'fileExists' | 'fileContains' | 'commandExitZero'; path?: string; needle?: string; command?: string }>,
    signal?: AbortSignal
  ): Promise<VerificationReport> {
    const results: VerificationCheck[] = [];
    for (const c of checks) {
      results.push(await this.verifyOne(c, signal));
    }
    if (results.length === 0) {
      return { verdict: 'UNVERIFIED', checks: [], at: new Date().toISOString() };
    }
    const allPassed = results.every((r) => r.passed);
    return { verdict: allPassed ? 'VERIFIED' : 'FAILED', checks: results, at: new Date().toISOString() };
  }

  private async verifyOne(
    c: { name: string; kind: 'fileExists' | 'fileContains' | 'commandExitZero'; path?: string; needle?: string; command?: string },
    signal?: AbortSignal
  ): Promise<VerificationCheck> {
    try {
      if (c.kind === 'fileExists' && c.path) {
        const abs = this.guard.resolve(c.path);
        const stat = await fs.stat(abs).catch(() => null);
        return { name: c.name, passed: stat !== null, detail: stat ? `${c.path} exists (${stat.size} bytes)` : `${c.path} does not exist` };
      }
      if (c.kind === 'fileContains' && c.path) {
        const abs = this.guard.resolve(c.path);
        const content = await fs.readFile(abs, 'utf-8').catch(() => '');
        const passed = content.includes(String(c.needle ?? ''));
        return { name: c.name, passed, detail: passed ? `found "${(c.needle ?? '').slice(0, 40)}" in ${c.path}` : `not found in ${c.path}` };
      }
      if (c.kind === 'commandExitZero' && c.command) {
        this.runner.assertAllowed(c.command);
        const res = await this.runner.run(c.command, signal);
        return {
          name: c.name,
          passed: res.exitCode === 0,
          detail: `exit ${res.exitCode} in ${res.durationMs}ms — ${(res.stdout || res.stderr).slice(-200).trim()}`,
        };
      }
      return { name: c.name, passed: false, detail: 'malformed check' };
    } catch (err) {
      return {
        name: c.name,
        passed: false,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
