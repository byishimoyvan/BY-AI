import path from 'path';
import { ToolDefinition } from '@by-ai-lab/shared';
import { WorkspacePolicy } from '@by-ai-lab/security';
import { z } from 'zod';
import fs from 'fs/promises';

export interface ProjectToolOptions {
  workspaceRoot: string;
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function createProjectTools(opts: ProjectToolOptions): ToolDefinition[] {
  const policy = new WorkspacePolicy(path.join(opts.workspaceRoot, 'projects'));

  const create: ToolDefinition = {
    id: 'project.create',
    name: 'Create project',
    description: 'Create a new project directory inside the projects workspace.',
    category: 'project',
    risk: 'APPROVAL_REQUIRED',
    requiredPermissions: ['project:create'],
    inputSchema: z.object({
      name: z.string().min(1).max(100).transform(slugify),
      description: z.string().max(2000).optional(),
    }),
    outputSchema: z.object({ success: z.boolean(), path: z.string(), name: z.string() }),
    executor: async (input) => {
      const target = path.resolve(opts.workspaceRoot, 'projects', input.name);
      await policy.assertAuthorized(target);
      await fs.mkdir(target, { recursive: true });
      if (input.description) {
        await fs.writeFile(path.join(target, 'README.md'), `# ${input.name}\n\n${input.description}\n`);
      }
      return { success: true, path: target, name: input.name };
    },
  };

  const inspect: ToolDefinition = {
    id: 'project.inspect',
    name: 'Inspect project',
    description: 'List the structure and files of an existing project.',
    category: 'project',
    risk: 'SAFE',
    requiredPermissions: [],
    inputSchema: z.object({ name: z.string() }),
    outputSchema: z.object({ files: z.array(z.string()), root: z.string() }),
    executor: async (input) => {
      const root = path.resolve(opts.workspaceRoot, 'projects', input.name);
      await policy.assertAuthorized(root);
      const files: string[] = [];
      const stack = [root];
      while (stack.length > 0) {
        const current = stack.pop()!;
        let entries;
        try {
          entries = await fs.readdir(current, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const e of entries) {
          const full = path.join(current, e.name);
          if (e.isDirectory()) {
            if (e.name === 'node_modules' || e.name === '.git' || e.name === '.next') continue;
            stack.push(full);
          } else {
            files.push(path.relative(root, full));
          }
        }
      }
      return { files: files.sort(), root };
    },
  };

  const test: ToolDefinition = {
    id: 'project.test',
    name: 'Test project',
    description: 'Inspect whether a project has a test setup. Does not execute arbitrary commands.',
    category: 'project',
    risk: 'SAFE',
    requiredPermissions: [],
    inputSchema: z.object({ name: z.string() }),
    outputSchema: z.object({ packageJson: z.boolean(), hasScripts: z.array(z.string()) }),
    executor: async (input) => {
      const root = path.resolve(opts.workspaceRoot, 'projects', input.name);
      await policy.assertAuthorized(root);
      try {
        const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf-8'));
        const scripts = Object.keys(pkg.scripts ?? {});
        return { packageJson: true, hasScripts: scripts };
      } catch {
        return { packageJson: false, hasScripts: [] };
      }
    },
  };

  const del: ToolDefinition = {
    id: 'project.delete',
    name: 'Delete project',
    description: 'Delete an entire project directory. DESTRUCTIVE and irreversible.',
    category: 'project',
    risk: 'APPROVAL_REQUIRED',
    requiredPermissions: ['project:delete'],
    inputSchema: z.object({ name: z.string() }),
    outputSchema: z.object({ success: z.boolean() }),
    executor: async (input) => {
      const target = path.resolve(opts.workspaceRoot, 'projects', input.name);
      await policy.assertAuthorized(target);
      await fs.rm(target, { recursive: true, force: true });
      return { success: true };
    },
  };

  return [create, inspect, test, del];
}