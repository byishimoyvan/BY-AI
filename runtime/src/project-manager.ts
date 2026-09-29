import fs from 'fs/promises';
import path from 'path';
import { WorkspacePolicy, PermissionError } from '@by-ai-lab/security';

export interface ProjectInfo {
  name: string;
  path: string;
  hasPackageJson: boolean;
  scripts: string[];
  files: number;
  description?: string;
}

export type ProjectTemplate = 'node' | 'plain';

export class ProjectError extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message);
    this.name = 'ProjectError';
  }
}

/**
 * BY AI project workspace manager. Everything stays inside the authorized
 * projects root and every path passes WorkspacePolicy first.
 */
export class ProjectManager {
  private policy: WorkspacePolicy;

  constructor(private projectsRoot: string) {
    this.policy = new WorkspacePolicy(projectsRoot);
  }

  resolve(name: string): string {
    const root = path.resolve(this.projectsRoot, name);
    this.policy.assertAuthorized(root);
    return root;
  }

  async exists(name: string): Promise<boolean> {
    const root = this.resolve(name);
    try {
      return (await fs.stat(root)).isDirectory();
    } catch {
      return false;
    }
  }

  async list(): Promise<ProjectInfo[]> {
    try {
      await fs.mkdir(this.projectsRoot, { recursive: true });
    } catch {
      /* ignore */
    }
    const entries = await fs.readdir(this.projectsRoot, { withFileTypes: true });
    const info: ProjectInfo[] = [];
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      try {
        info.push(await this.inspect(e.name));
      } catch {
        // skip unreadable entries
      }
    }
    return info.sort((a, b) => a.name.localeCompare(b.name));
  }

  async inspect(name: string): Promise<ProjectInfo & { fileList: string[]; root: string }> {
    const root = this.resolve(name);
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
          if (['node_modules', '.git', '.next', 'dist', '.byai'].includes(e.name)) continue;
          stack.push(full);
        } else if (e.isFile()) {
          files.push(path.relative(root, full));
        }
      }
    }

    let hasPackageJson = false;
    let scripts: string[] = [];
    let description: string | undefined;
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf-8'));
      hasPackageJson = true;
      scripts = Object.keys(pkg.scripts ?? {});
      description = pkg.description;
    } catch {
      // no package.json
    }

    return {
      name,
      path: root,
      hasPackageJson,
      scripts,
      files: files.length,
      description,
      fileList: files.sort(),
      root,
    };
  }

  async create(input: { name: string; template?: ProjectTemplate; description?: string }): Promise<{ name: string; path: string; files: string[] }> {
    const name = slugify(input.name);
    if (!name) throw new ProjectError('INVALID_NAME', 'Project name must contain letters or numbers.');
    const root = this.resolve(name);

    let exists = false;
    try {
      const st = await fs.stat(root);
      exists = st.isDirectory();
    } catch {
      /* not exists */
    }
    if (exists) throw new ProjectError('PROJECT_EXISTS', `Project '${name}' already exists.`);
    if (name === 'node_modules' || name.includes('..')) {
      throw new PermissionError('PATH_BLOCKED', `Invalid project name: ${input.name}`);
    }

    const template = input.template ?? 'node';
    const files = await scaffold(root, name, template, input.description);
    return { name, path: root, files };
  }

  testInput(name: string): { command: string; cwd: string; project: string } {
    return { command: 'npm test', cwd: this.resolve(name), project: name };
  }

  buildInput(name: string): { command: string; cwd: string; project: string } {
    return { command: 'npm run build', cwd: this.resolve(name), project: name };
  }
}

export { WorkspacePolicy };

async function scaffold(root: string, name: string, template: ProjectTemplate, description?: string): Promise<string[]> {
  await fs.mkdir(root, { recursive: true });

  if (template === 'node') {
    await fs.writeFile(
      path.join(root, 'package.json'),
      JSON.stringify(
        {
          name,
          version: '1.0.0',
          private: true,
          description: description ?? `${name} created by BY AI`,
          type: 'module',
          scripts: {
            dev: 'node src/index.js',
            start: 'node src/index.js',
            test: 'node --test tests/*.test.js',
            build: 'node --check src/index.js && node --check tests/app.test.js',
          },
        },
        null,
        2
      ) + '\n'
    );

    await fs.mkdir(path.join(root, 'src'), { recursive: true });
    await fs.mkdir(path.join(root, 'tests'), { recursive: true });

    await fs.writeFile(
      path.join(root, 'src', 'index.js'),
      [
        "import http from 'node:http';",
        "import { fileURLToPath } from 'node:url';",
        '',
        `export const NAME = '${name}';`,
        '',
        'export function greet(who = "world") {',
        '  return `Hello, ${who}!`;',
        '}',
        '',
        'export function handler(_req, res) {',
        '  res.writeHead(200, { "Content-Type": "application/json" });',
        '  res.end(JSON.stringify({ service: NAME, ok: true }));',
        '}',
        '',
        'const isDirect = (() => {',
        '  try {',
        '    return process.argv[1] && import.meta.url === fileURLToPath(process.argv[1]);',
        '  } catch {',
        '    return false;',
        '  }',
        '})();',
        '',
        'if (isDirect) {',
        '  const port = Number(process.env.PORT ?? 3100);',
        '  const server = http.createServer(handler);',
        '  server.listen(port, () => {',
        `    console.log(\`${name} listening on http://localhost:\${port}\`);`,
        '  });',
        '}',
        '',
      ].join('\n')
    );

    await fs.writeFile(
      path.join(root, 'tests', 'app.test.js'),
      [
        "import { test } from 'node:test';",
        "import assert from 'node:assert/strict';",
        "import { greet, NAME } from '../src/index.js';",
        '',
        'test(`project ${NAME} exposes a greeting`, () => {',
        '  assert.equal(greet("BY AI"), "Hello, BY AI!");',
        '});',
        '',
      ].join('\n')
    );

    await fs.writeFile(
      path.join(root, 'README.md'),
      `# ${name}\n\n${description ?? 'A Node.js project created by BY AI.'}\n\nRun \`npm test\` to execute tests.\n`
    );

    return ['package.json', 'src/index.js', 'tests/app.test.js', 'README.md'];
  }

  await fs.writeFile(
    path.join(root, 'README.md'),
    `# ${name}\n\n${description ?? 'A plain BY AI project.'}\n`
  );
  return ['README.md'];
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
}