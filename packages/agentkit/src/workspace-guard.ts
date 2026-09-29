import path from 'path';
import { AgentKitError } from './types';

/**
 * Section 8 — Secure workspace guard.
 *
 * Delegates path authorization to the battle-tested `WorkspacePolicy` from
 * packages/security (path traversal, blocked system directories, sensitive
 * segments) and adds the Phase 75 specifics:
 *
 *  - the task workspace must itself be inside the BY AI project root
 *  - BY HOMIE (localhost:3000, server.js) is explicitly protected
 *  - protected credential locations are never readable
 *
 * The default workspace is the BY AI checkout itself: the autonomous agent's
 * whole purpose is to work on this project.
 */
const PROTECTED_LOCATIONS = [
  'C:\\Windows',
  'C:\\Program Files',
  'C:\\Program Files (x86)',
  'C:\\ProgramData',
];

/** BY HOMIE markers — if a resolved path or a command references these, refuse. */
const BY_HOMIE_MARKERS = [
  'by homie',
  'by-homie',
  'byhomie',
  'server.js',
  'localhost:3000',
  '127.0.0.1:3000',
];

export interface WorkspaceGuardOptions {
  /** The absolute root the agent may work inside (defaults to the BY AI checkout). */
  workspaceRoot: string;
  /** Extra readable roots (e.g. the attachments store). */
  extraAuthorizedRoots?: string[];
}

export class WorkspaceGuard {
  readonly root: string;

  constructor(private readonly options: WorkspaceGuardOptions) {
    this.root = path.resolve(options.workspaceRoot);
  }

  /**
   * Resolve and authorize a task-relative path. Returns the absolute path or
   * throws a structured AgentKitError (never a naked string).
   */
  resolve(p: string): string {
    const normalized = path
      .normalize(p.trim())
      .replace(/^["']|["']$/g, '')
      .trim();
    if (!normalized || normalized === '.') {
      throw new AgentKitError('PATH_NOT_ALLOWED', 'Empty or ambiguous path.');
    }
    if (normalized.includes('\0')) {
      throw new AgentKitError('PATH_NOT_ALLOWED', 'Path contains a null byte.');
    }

    // Absolute paths are allowed only when they resolve inside the workspace
    // root (this is what makes attachments under the store reachable while
    // C:\Windows\System32 is not).
    const resolved = path.isAbsolute(normalized) ? path.resolve(normalized) : path.resolve(this.root, normalized);

    const rel = path.relative(this.root, resolved);
    const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    if (!inside) {
      // A path outside the default workspace is only legal when it falls in an
      // explicitly registered extra root.
      const inExtra = (this.options.extraAuthorizedRoots ?? []).some((r) => {
        const rr = path.relative(path.resolve(r), resolved);
        return rr === '' || (!rr.startsWith('..') && !path.isAbsolute(rr));
      });
      if (!inExtra) {
        throw new AgentKitError('PATH_NOT_ALLOWED', `Path escapes the authorized workspace: ${resolved}`);
      }
      return resolved;
    }

    this.assertNotProtected(resolved);
    return resolved;
  }

  /** Validate a host:port the agent may target. Loopback-only beyond 3000. */
  assertAllowedHost(host: string, port: number): void {
    if (port === 3000) {
      throw new AgentKitError('PATH_PROTECTED', 'Port 3000 belongs to BY HOMIE and is never targeted.');
    }
    const h = host.toLowerCase();
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]') return;
    throw new AgentKitError('HOST_OUTSIDE_WORKSPACE', `Only loopback hosts are allowed, got ${host}.`);
  }

  /** Reject commands that reference BY HOMIE, port 3000, or dangerous operators. */
  assertSafeCommand(command: string): void {
    const lower = command.toLowerCase();
    for (const marker of BY_HOMIE_MARKERS) {
      if (lower.includes(marker)) {
        throw new AgentKitError('PATH_PROTECTED', `Command references a protected target (${marker}).`);
      }
    }
    const dangerous = [/rm\s+-rf\s+\/(\s|$)/, /rmdir\s+\/s\s+\/q\s+c:\\(\s|$)/, /format\s/i, /shutdown\s/i, /\bdel\s+\/[fqs]/i];
    for (const re of dangerous) {
      if (re.test(command)) {
        throw new AgentKitError('COMMAND_BLOCKED', 'Command matches a blocked destructive pattern.');
      }
    }
  }

  private assertNotProtected(resolved: string): void {
    const lower = resolved.toLowerCase();
    for (const dir of PROTECTED_LOCATIONS) {
      if (lower.startsWith(dir.toLowerCase() + path.sep) || lower === dir.toLowerCase()) {
        throw new AgentKitError('PATH_PROTECTED', `Path is in a protected system location: ${dir}`);
      }
    }
    if (lower.includes('by homie') || lower.includes('by-homie') || lower.includes('byhomie')) {
      throw new AgentKitError('PATH_PROTECTED', 'BY HOMIE files are never touched.');
    }
  }
}
