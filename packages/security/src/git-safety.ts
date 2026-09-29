import { execFile } from 'child_process';

/**
 * Phase 76 — GitSafetyGuard.
 *
 * Root-cause hardening for the "study X ran git checkout/commit" incident.
 * Even when an intent is classified GIT (or an approved coding task needs
 * git), a MUTATING git operation must never run blind:
 *
 *  1. the target directory must actually be a git repository
 *     (`git rev-parse --is-inside-work-tree`)
 *  2. destructive/history commands are always refused
 *  3. `git init` is a separate explicit step (never implicit)
 *
 * Read-only git (status/diff/log) is allowed to report "not a repository".
 * Lives in packages/security because both the agent and the tool packages
 * already depend on it (no dependency cycle).
 */
export type GitOperation =
  | 'status'
  | 'diff'
  | 'log'
  | 'commit'
  | 'checkout'
  | 'branch'
  | 'push'
  | 'pull'
  | 'init'
  | 'clone'
  | 'reset';

const MUTATING: ReadonlySet<GitOperation> = new Set(['commit', 'checkout', 'branch', 'push', 'pull', 'init', 'clone', 'reset']);
const ALWAYS_BLOCKED: ReadonlySet<GitOperation> = new Set(['reset', 'clone']);

export class GitSafetyGuard {
  /** Resolve `git <op>` argv safely (no shell, no injection). */
  static argv(op: GitOperation, args: string[]): string[] {
    return ['git', op, ...args];
  }

  constructor(private readonly cwd: string) {}

  /** True only when `cwd` is inside a real git work tree (safe probe). */
  async isGitRepository(): Promise<boolean> {
    try {
      const stdout = await this.exec(['git', 'rev-parse', '--is-inside-work-tree']);
      return stdout.trim() === 'true';
    } catch {
      return false;
    }
  }

  /**
   * Gate a git operation. Throws (with an honest message) when the operation
   * must not proceed. Read-only ops pass without a repo check so they can
   * report "not a repository" honestly.
   */
  async assertAllowed(op: GitOperation): Promise<{ allowed: boolean; reason?: string }> {
    if (ALWAYS_BLOCKED.has(op)) {
      throw new Error(`GIT_OPERATION_BLOCKED: "git ${op}" is never executed by BY AI.`);
    }
    if (op === 'init') {
      // git init is creation, not mutation of an existing repo: allowed but
      // only via the explicit approval flow (risk=APPROVAL_REQUIRED upstream).
      return { allowed: true, reason: 'init-requires-approval' };
    }
    if (!MUTATING.has(op)) {
      return { allowed: true }; // read-only: repo check optional
    }
    const isRepo = await this.isGitRepository();
    if (!isRepo) {
      throw new Error('This folder is not a Git repository.');
    }
    return { allowed: true };
  }

  private exec(argv: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(argv[0], argv.slice(1), { cwd: this.cwd, windowsHide: true, timeout: 10_000 }, (err, stdout) => {
        if (err) reject(err);
        else resolve(String(stdout ?? ''));
      });
    });
  }
}
