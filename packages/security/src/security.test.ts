import { describe, it, expect } from 'vitest';
import {
  ApprovalService,
  ApprovalError,
  PermissionService,
  WorkspacePolicy,
  PermissionError,
  SecretRedactor,
  redact,
  CommandPolicy,
  CommandError,
  isAuthorizedPath,
} from '@by-ai-lab/security';
import path from 'path';

describe('SecretRedactor', () => {
  it('redacts well-known secret patterns from strings', () => {
    const out = SecretRedactor.redactString(
      'key "sk-abc123def456secretkey789" and Bearer token_1234567890abcdef'
    );
    expect(out).not.toContain('sk-abc123def456secretkey789');
    expect(out).not.toContain('token_1234567890abcdef');
    expect(out).toContain('REDACTED');
  });

  it('redacts sensitive object keys recursively', () => {
    const input = {
      apiKey: 'sk-12345abc',
      nested: { password: 'hunter2', username: 'dev' },
      list: [{ token: 'abc' }, { keep: 'ok' }],
    };
    const out = SecretRedactor.redact(input) as typeof input;
    expect(out.apiKey).toBe('[REDACTED]');
    expect((out.nested as { password: string }).password).toBe('[REDACTED]');
    expect((out.nested as { username: string }).username).toBe('dev');
    expect((out.list as { token: string }[])[0].token).toBe('[REDACTED]');
    expect((out.list as { token: string }[])[1]).toEqual({ keep: 'ok' });
  });

  it('flags sensitive keys', () => {
    expect(SecretRedactor.isSensitiveKey('api_key')).toBe(true);
    expect(SecretRedactor.isSensitiveKey('SECRET')).toBe(true);
    expect(SecretRedactor.isSensitiveKey('username')).toBe(false);
  });

  it('leaves non-secret objects unchanged', () => {
    const input = { foo: 'bar', count: 3 };
    expect(redact(input)).toEqual(input);
  });
});

describe('PathSecurity (WorkspacePolicy)', () => {
  const wsRoot = path.resolve('C:\\Users\\Lenovo\\Desktop\\BY AI\\workspace');

  it('allows paths inside the workspace root', () => {
    const policy = new WorkspacePolicy(wsRoot);
    const resolved = policy.resolveWithinWorkspace('projects/hello/server.js');
    expect(resolved).toBe(path.join(wsRoot, 'projects', 'hello', 'server.js'));
  });

  it('rejects path traversal outside the workspace', () => {
    const policy = new WorkspacePolicy(wsRoot);
    expect(() => policy.resolveWithinWorkspace('../../etc/passwd')).toThrow(PermissionError);
    expect(() => policy.resolveWithinWorkspace('..\\..\\Windows\\system32')).toThrow(PermissionError);
  });

  it('rejects sensitive segments (dotfiles, credentials)', () => {
    const policy = new WorkspacePolicy(wsRoot);
    expect(() => policy.resolveWithinWorkspace('.env')).toThrow(PermissionError);
    expect(() => policy.resolveWithinWorkspace('projects/x/.ssh/id_rsa')).toThrow(PermissionError);
  });

  it('blocks absolute paths outside authorized roots', () => {
    const policy = new WorkspacePolicy(wsRoot);
    expect(() => policy.assertAuthorized('C:\\Windows\\system32\\foo.exe')).toThrow(PermissionError);
  });

  it('permits explicit authorized roots', () => {
    const policy = new WorkspacePolicy(wsRoot);
    const target = 'C:\\Users\\Lenovo\\Desktop\\BY AI\\shared\\data.txt';
    expect(() => policy.assertAuthorized(target, ['C:\\Users\\Lenovo\\Desktop\\BY AI\\shared'])).not.toThrow();
    expect(isAuthorizedPath(target, wsRoot, ['C:\\Users\\Lenovo\\Desktop\\BY AI\\shared'])).toBe(true);
  });
});

describe('PermissionService', () => {
  const service = new PermissionService();

  it('classifies tools by risk', () => {
    expect(service.riskLevel('filesystem.list')).toBe('SAFE');
    expect(service.riskLevel('project.create')).toBe('APPROVAL_REQUIRED');
    expect(service.riskLevel('network.inventory')).toBe('APPROVAL_REQUIRED');
  });

  it('blocks unknown/disabled tools', () => {
    expect(service.riskLevel('not.real')).toBe('BLOCKED');
    expect(service.isBlocked('not.real')).toBe(true);
  });

  it('supports override mapping', () => {
    const svc = new PermissionService({ 'filesystem.list': 'APPROVAL_REQUIRED' });
    expect(svc.requiresApproval('filesystem.list')).toBe(true);
    expect(svc.isSafe('filesystem.list')).toBe(false);
  });
});

function makeFakeDb() {
  const rows: Record<string, unknown>[] = [];
  const db = {
    approvalRequest: {
      value: rows,
      async create({ data }: { data: Record<string, unknown> }) {
        const row = { id: 'ap_' + (rows.length + 1), ...data, createdAt: new Date() };
        rows.push(row);
        return row;
      },
      async findMany(opts: { where: Record<string, unknown> } | undefined) {
        let out = rows;
        if (opts?.where) {
          const w = opts.where as Record<string, unknown>;
          out = rows.filter((r) =>
            Object.entries(w).every(([k, v]) => r[k as keyof typeof r] === v)
          );
        }
        return out;
      },
      async findUnique({ where }: { where: Record<string, unknown> }) {
        return rows.find((r) => r.id === where.id);
      },
      async update({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) {
        const row = rows.find((r) => r.id === where.id);
        if (!row) throw new Error('NOT_FOUND');
        Object.assign(row, data);
        return row;
      },
    },
  };
  return db;
}

describe('ApprovalService', () => {
  it('creates a pending approval with expiry', async () => {
    const db = makeFakeDb() as unknown as ConstructorParameters<typeof ApprovalService>[0];
    const svc = new ApprovalService(db);
    const rec = await svc.create({
      userId: 'u1',
      toolId: 'project.create',
      risk: 'APPROVAL_REQUIRED',
      reason: 'test',
      input: { name: 'demo' },
    });
    expect(rec.status).toBe('PENDING');
    expect(rec.toolId).toBe('project.create');
    expect(rec.expiresAt.getTime()).toBeGreaterThan(Date.now());
    // The user message in demo is not persisted; input is redacted for storage but returned raw.
    expect(rec.input).toEqual({ name: 'demo' });
  });

  it('approves, rejects, and cancels for the owner', async () => {
    const db = makeFakeDb() as unknown as ConstructorParameters<typeof ApprovalService>[0];
    const svc = new ApprovalService(db);

    const rec = await svc.create({
      userId: 'u1',
      toolId: 'project.create',
      risk: 'APPROVAL_REQUIRED',
      reason: 'test',
      input: {},
    });

    const approved = await svc.approve(rec.id, 'u1');
    expect(approved.status).toBe('APPROVED');

    const rec2 = await svc.create({ userId: 'u1', toolId: 'x', risk: 'SAFE', reason: 't', input: {} });
    const rejected = await svc.reject(rec2.id, 'u1');
    expect(rejected.status).toBe('REJECTED');

    const rec3 = await svc.create({ userId: 'u1', toolId: 'x', risk: 'SAFE', reason: 't', input: {} });
    const cancelled = await svc.cancel(rec3.id, 'u1');
    expect(cancelled.status).toBe('CANCELLED');
  });

  it('rejects approval on already-resolved request', async () => {
    const db = makeFakeDb() as unknown as ConstructorParameters<typeof ApprovalService>[0];
    const svc = new ApprovalService(db);
    const rec = await svc.create({ userId: 'u1', toolId: 'x', risk: 'SAFE', reason: 't', input: {} });
    await svc.approve(rec.id, 'u1');
    await expect(svc.approve(rec.id, 'u1')).rejects.toThrow(ApprovalError);
  });

  it('forbids acting on someone elses approval', async () => {
    const db = makeFakeDb() as unknown as ConstructorParameters<typeof ApprovalService>[0];
    const svc = new ApprovalService(db);
    const rec = await svc.create({ userId: 'u1', toolId: 'x', risk: 'SAFE', reason: 't', input: {} });
    await expect(svc.approve(rec.id, 'u2')).rejects.toThrow(ApprovalError);
  });
});

describe('CommandPolicy', () => {
  it('enforces a working directory requirement', () => {
    const policy = new CommandPolicy({
      authorizedRoots: ['C:\\Users\\Lenovo\\Desktop\\BY AI\\workspace'],
    });
    expect(() => policy.execute('help', '')).toThrow(CommandError);
  });
});
