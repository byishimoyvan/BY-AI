import path from 'path';
import { ToolDefinition } from '@by-ai-lab/shared';
import { WorkspacePolicy } from '@by-ai-lab/security';
import { z } from 'zod';
import { CommandPolicy, GitSafetyGuard } from '@by-ai-lab/security';

export interface GitToolOptions {
  workspaceRoot: string;
}

export function createGitTools(opts: GitToolOptions): ToolDefinition[] {
  const policy = new WorkspacePolicy(path.join(opts.workspaceRoot, 'projects'));

  function projectRoot(name: string): string {
    const root = path.resolve(opts.workspaceRoot, 'projects', name);
    policy.assertAuthorized(root);
    return root;
  }

  function git(args: string, cwd: string) {
    const cmd = new CommandPolicy({
      authorizedRoots: [cwd],
      timeoutMs: 15_000,
      outputLimitBytes: 100 * 1024,
      shell: false,
    });
    return cmd.execute(`git ${args}`, cwd);
  }

  const status: ToolDefinition = {
    id: 'git.status',
    name: 'Git status',
    description: 'Show working tree status of a project.',
    category: 'git',
    risk: 'SAFE',
    requiredPermissions: [],
    inputSchema: z.object({ project: z.string() }),
    outputSchema: z.object({ gitRepo: z.boolean(), branch: z.string().nullable(), status: z.string() }),
    executor: async (input) => {
      const root = projectRoot(input.project);
      const branch = await git('rev-parse --abbrev-ref HEAD', root).catch(() => null);
      const statusRes = await git('status --short', root).catch(() => ({ stdout: '', stderr: '', exitCode: 1, durationMs: 0 }));
      return {
        gitRepo: branch !== null,
        branch: branch?.stdout.trim() ?? null,
        status: statusRes.stdout,
      };
    },
  };

  const diff: ToolDefinition = {
    id: 'git.diff',
    name: 'Git diff',
    description: 'Show uncommitted changes of a project.',
    category: 'git',
    risk: 'SAFE',
    requiredPermissions: [],
    inputSchema: z.object({ project: z.string() }),
    outputSchema: z.object({ diff: z.string() }),
    executor: async (input) => {
      const root = projectRoot(input.project);
      const res = await git('diff', root).catch(() => ({ stdout: '', stderr: '', exitCode: 1, durationMs: 0 }));
      return { diff: res.stdout };
    },
  };

  const log: ToolDefinition = {
    id: 'git.log',
    name: 'Git log',
    description: 'Show recent commit history of a project.',
    category: 'git',
    risk: 'SAFE',
    requiredPermissions: [],
    inputSchema: z.object({ project: z.string(), limit: z.number().int().positive().max(100).default(20) }),
    outputSchema: z.object({ log: z.string() }),
    executor: async (input) => {
      const root = projectRoot(input.project);
      const res = await git(`log --oneline -${input.limit}`, root).catch(() => ({ stdout: '', stderr: '', exitCode: 1, durationMs: 0 }));
      return { log: res.stdout };
    },
  };

  const commit: ToolDefinition = {
    id: 'git.commit',
    name: 'Git commit',
    description: 'Create a git commit in a project. Approval required.',
    category: 'git',
    risk: 'APPROVAL_REQUIRED',
    requiredPermissions: ['git:commit'],
    inputSchema: z.object({ project: z.string(), message: z.string().min(1).max(200) }),
    outputSchema: z.object({ success: z.boolean(), output: z.string() }),
    executor: async (input) => {
      const root = projectRoot(input.project);
      // Phase 76 GitSafetyGuard: verify the target really is a repository
      // BEFORE any mutating git command. Never blind-commit into a folder.
      const guard = new GitSafetyGuard(root);
      if (!(await guard.isGitRepository())) {
        return { success: false, output: 'This folder is not a Git repository. Initialize one explicitly (git init) if you want version control here.' };
      }
      await git('add .', root);
      const commitRes = await git(`commit -m "${input.message.replace(/"/g, '\\"')}"`, root);
      return { success: commitRes.exitCode === 0, output: commitRes.stdout || commitRes.stderr };
    },
  };

  return [status, diff, log, commit];
}