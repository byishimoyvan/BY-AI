import path from 'path';

const SENSITIVE_SEGMENTS = [
  '.env',
  '.ssh',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  '.git-credentials',
  '.gnupg',
  'secrets',
  '.aws',
  '.azure',
  'credentials',
  'authorized_keys',
  '.npmrc',
  'known_hosts',
];

const BLOCKED_DIRECTORIES = [
  'C:\\Windows',
  'C:\\Program Files',
  'C:\\Program Files (x86)',
  '/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/var',
  '/proc',
  '/sys',
  '/root',
  '/System',
  '/Library',
  '/Users/Shared',
];

export class WorkspacePolicy {
  constructor(private workspaceRoot: string) {}

  getRoot(): string {
    return path.resolve(this.workspaceRoot);
  }

  /**
   * Resolve a user-supplied relative path against the workspace root and verify
   * that the result stays inside an authorized root.
   */
  resolveWithinWorkspace(relativePath: string, authorizedRoots: string[] = []): string {
    const base = path.resolve(this.getRoot());
    const resolved = path.resolve(base, relativePath);
    return this.assertAuthorized(resolved, authorizedRoots);
  }

  assertAuthorized(target: string, authorizedRoots: string[] = []): string {
    const resolved = path.resolve(target);
    const roots = [this.getRoot(), ...authorizedRoots.map((r) => path.resolve(r))];

    const inside = roots.some((root) => {
      const rel = path.relative(root, resolved);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    });
    if (!inside) {
      throw new PermissionError('PATH_NOT_AUTHORIZED', `Path is outside authorized workspaces: ${resolved}`);
    }

    for (const blocked of BLOCKED_DIRECTORIES) {
      const blockedAbs = path.resolve(blocked);
      const rel = path.relative(blockedAbs, resolved);
      const isUnder = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
      if (isUnder) {
        throw new PermissionError('PATH_BLOCKED', `Path is in a blocked directory: ${blocked}`);
      }
    }

    const segments = resolved.split(path.sep).filter(Boolean);
    for (const seg of segments) {
      if (SENSITIVE_SEGMENTS.some((s) => seg === s || seg.startsWith(s + '.'))) {
        throw new PermissionError(
          'SENSITIVE_PATH_BLOCKED',
          `Path contains a sensitive segment (${seg}) and is blocked by default`
        );
      }
    }

    return resolved;
  }

  isSensitivePath(target: string): boolean {
    const segments = target.split(path.sep).filter(Boolean);
    return segments.some((seg) => SENSITIVE_SEGMENTS.includes(seg));
  }
}

export class PermissionError extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message);
    this.name = 'PermissionError';
  }
}

export function isAuthorizedPath(target: string, workspaceRoot: string, authorizedRoots: string[] = []): boolean {
  try {
    new WorkspacePolicy(workspaceRoot).assertAuthorized(target, authorizedRoots);
    return true;
  } catch {
    return false;
  }
}