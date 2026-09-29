import fs from 'fs/promises';
import path from 'path';
import { ToolDefinition, ToolContext, createDiff } from '@by-ai-lab/shared';
import { WorkspacePolicy, PermissionError } from '@by-ai-lab/security';
import { z } from 'zod';

export interface FsToolOptions {
  workspaceRoot: string;
}

export function createFilesystemTools(opts: FsToolOptions): ToolDefinition[] {
  const policy = new WorkspacePolicy(opts.workspaceRoot);

  function resolve(p: string, ctx: ToolContext): string {
    return policy.resolveWithinWorkspace(p, [
      opts.workspaceRoot,
      ...ctx.authorizedDirectories.map((d) => path.resolve(d)),
    ]);
  }

  const list: ToolDefinition = {
    id: 'filesystem.list',
    name: 'List directory',
    description: 'List files and directories inside the authorized workspace.',
    category: 'filesystem',
    risk: 'SAFE',
    requiredPermissions: [],
    inputSchema: z.object({ path: z.string().default('.') }),
    outputSchema: z.object({ entries: z.array(z.object({ name: z.string(), type: z.string(), size: z.number().nullable() })) }),
    executor: async (input, ctx) => {
      const target = resolve(input.path, ctx);
      const entries = await fs.readdir(target, { withFileTypes: true });
      const result = [];
      for (const e of entries) {
        let size: number | null = null;
        let type = e.isDirectory() ? 'directory' : 'file';
        if (e.isFile()) {
          try {
            const st = await fs.stat(path.join(target, e.name));
            size = st.size;
          } catch {
            size = null;
          }
        } else if (e.isSymbolicLink()) {
          type = 'symlink';
        }
        result.push({ name: e.name, type, size });
      }
      return { entries: result, path: target };
    },
  };

  const read: ToolDefinition = {
    id: 'filesystem.read',
    name: 'Read file',
    description: 'Read the contents of an authorized file.',
    category: 'filesystem',
    risk: 'SAFE',
    requiredPermissions: [],
    inputSchema: z.object({ path: z.string() }),
    outputSchema: z.object({ content: z.string(), path: z.string() }),
    executor: async (input, ctx) => {
      const target = resolve(input.path, ctx);
      const content = await fs.readFile(target, 'utf-8');
      return { content, path: target };
    },
  };

  const search: ToolDefinition = {
    id: 'filesystem.search',
    name: 'Search files',
    description: 'Search for files by filename pattern inside the authorized workspace.',
    category: 'filesystem',
    risk: 'SAFE',
    requiredPermissions: [],
    inputSchema: z.object({
      query: z.string(),
      path: z.string().default('.'),
      maxResults: z.number().int().positive().max(200).default(50),
    }),
    outputSchema: z.object({ matches: z.array(z.object({ path: z.string(), name: z.string() })) }),
    executor: async (input, ctx) => {
      const base = resolve(input.path, ctx);
      const matches = [];
      const q = input.query.toLowerCase();
      const stack = [base];
      let scanned = 0;
      while (stack.length > 0 && matches.length < input.maxResults && scanned < 5000) {
        const current = stack.pop()!;
        scanned++;
        let entries;
        try {
          entries = await fs.readdir(current, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const e of entries) {
          const full = path.join(current, e.name);
          if (e.isFile()) {
            if (e.name.toLowerCase().includes(q)) {
              matches.push({ path: full, name: e.name });
              if (matches.length >= input.maxResults) break;
            }
          } else if (e.isDirectory()) {
            stack.push(full);
          }
        }
      }
      return { matches };
    },
  };

  const write: ToolDefinition = {
    id: 'filesystem.write',
    name: 'Write file',
    description: 'Create or update an authorized file. Approval required when the file exists or content changes.',
    category: 'filesystem',
    risk: 'APPROVAL_REQUIRED',
    requiredPermissions: ['filesystem:write'],
    inputSchema: z.object({ path: z.string(), content: z.string() }),
    outputSchema: z.object({ success: z.boolean(), created: z.boolean(), path: z.string(), diff: z.string().optional() }),
    executor: async (input, ctx) => {
      const target = resolve(input.path, ctx);
      let existed = true;
      let previous = null;
      try {
        previous = await fs.readFile(target, 'utf-8');
      } catch {
        existed = false;
      }
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, input.content, 'utf-8');
      return {
        success: true,
        created: !existed,
        path: target,
        diff: createDiff(previous ?? '', input.content, input.path),
      };
    },
  };

  const mkdir: ToolDefinition = {
    id: 'filesystem.mkdir',
    name: 'Create directory',
    description: 'Create a directory inside the authorized workspace.',
    category: 'filesystem',
    risk: 'APPROVAL_REQUIRED',
    requiredPermissions: ['filesystem:write'],
    inputSchema: z.object({ path: z.string() }),
    outputSchema: z.object({ success: z.boolean(), path: z.string() }),
    executor: async (input, ctx) => {
      const target = resolve(input.path, ctx);
      await fs.mkdir(target, { recursive: true });
      return { success: true, path: target };
    },
  };

  const del: ToolDefinition = {
    id: 'filesystem.delete',
    name: 'Delete file',
    description: 'Delete an authorized workspace file. Destructive; requires explicit confirmation.',
    category: 'filesystem',
    risk: 'APPROVAL_REQUIRED',
    requiredPermissions: ['filesystem:delete'],
    inputSchema: z.object({ path: z.string() }),
    outputSchema: z.object({ success: z.boolean(), path: z.string() }),
    executor: async (input, ctx) => {
      const target = resolve(input.path, ctx);
      try {
        await fs.access(target);
      } catch {
        throw new PermissionError('FILE_NOT_FOUND', `File does not exist: ${input.path}`);
      }
      await fs.unlink(target);
      return { success: true, path: target };
    },
  };

  return [list, read, search, write, mkdir, del];
}