import path from 'path';
import { ToolDefinition } from '@by-ai-lab/shared';
import { CommandPolicy, classifyCommand, CommandCategory, GitSafetyGuard } from '@by-ai-lab/security';
import { z } from 'zod';

export interface TerminalToolOptions {
  workspaceRoot: string;
  timeoutMs?: number;
  outputLimitBytes?: number;
  enabled: boolean;
}

export function createTerminalTool(opts: TerminalToolOptions): ToolDefinition {
  return {
    id: 'terminal.execute',
    name: 'Execute terminal command',
    description:
      'Execute a shell command inside an authorized workspace directory. Always approval-required and sandboxed.',
    category: 'terminal',
    risk: 'APPROVAL_REQUIRED',
    requiredPermissions: ['terminal:execute'],
    inputSchema: z.object({
      command: z.string().min(1).max(2000),
      cwd: z.string().default('.'),
      timeoutMs: z.number().int().positive().max(120_000).optional(),
    }),
    outputSchema: z.object({
      stdout: z.string(),
      stderr: z.string(),
      exitCode: z.number().nullable(),
      durationMs: z.number(),
      category: z.string().optional(),
      reason: z.string().optional(),
    }),
    executor: async (input, ctx) => {
      if (!opts.enabled) {
        throw new Error('LOCAL TERMINAL NOT ENABLED');
      }
      const workspace = path.resolve(opts.workspaceRoot);
      const cwd = path.resolve(workspace, input.cwd);
      const rel = path.relative(workspace, cwd);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error('Working directory outside authorized workspace');
      }

      // CommandPolicy gate: BLOCKED commands never reach the shell.
      const classified = classifyCommand(input.command);
      if (classified.category === 'BLOCKED') {
        throw new Error(`Command blocked by policy: ${classified.reason ?? 'BLOCKED'}`);
      }

      // Phase 76 GitSafetyGuard: a shell-run MUTATING git command must never
      // execute blind in a non-repository (the "study X ran git checkout"
      // incident could equally arrive via terminal.execute).
      const gitMutating = /^git\s+(commit|checkout|push|pull|branch|merge|rebase|init)\b/i.exec(input.command.trim());
      if (gitMutating) {
        const guard = new GitSafetyGuard(cwd);
        if (!(await guard.isGitRepository())) {
          throw new Error('This folder is not a Git repository. Initialize one explicitly (git init) if you want version control here.');
        }
        if (/^git\s+(reset|clone)\b/i.test(input.command.trim())) {
          throw new Error('GIT_OPERATION_BLOCKED: "git reset/clone" is never executed by BY AI.');
        }
      }

      const policy = new CommandPolicy({
        authorizedRoots: [workspace, ...ctx.authorizedDirectories],
        timeoutMs: input.timeoutMs ?? opts.timeoutMs,
        outputLimitBytes: opts.outputLimitBytes,
      });

      const result = await policy.execute(input.command, cwd);
      return {
        ...result,
        category: classified.category as CommandCategory,
        ...(classified.reason ? { reason: classified.reason } : {}),
      };
    },
  };
}