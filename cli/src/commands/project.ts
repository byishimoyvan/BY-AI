import { BYAIRuntime } from '@by-ai-lab/runtime';
import path from 'path';
import fs from 'fs';
import { renderTable } from '../ui';
import { CliUsageError, ParsedArgs, flagString, requirePositional } from '../args';
import { confirm } from '../repl';

export async function projectCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0] ?? 'list';

  if (action === 'index') {
    const dir = args.positional[1] ?? '.';
    const collection = flagString(args, 'collection');
    const resolved = path.resolve(runtime.config.workspaceRoot, dir);
    if (!fs.existsSync(resolved)) {
      throw new CliUsageError(`Directory not found: ${resolved}`);
    }
    console.log(`Indexing project: ${resolved}`);
    console.log('  (files, symbols, entry points, manifests — with .gitignore/.byaiignore rules)\n');
    const t0 = Date.now();
    const { result, index } = await runtime.knowledge.importProject(resolved, { collection });
    console.log(`  Files indexed in project map: ${index.fileCount} (${(index.totalBytes / 1024).toFixed(1)} KB)`);
    console.log(`  Languages: ${Object.entries(index.languages).map(([l, n]) => `${l}(${n})`).join(', ') || 'none'}`);
    if (index.entryPoints.length) console.log(`  Entry points: ${index.entryPoints.join(', ')}`);
    for (const n of index.notes) console.log(`  Note: ${n}`);
    console.log(`\nStored as knowledge source '${result.sourceName}' (${result.chunks} chunk(s), ${result.embedded}/${result.chunks} embedded) in ${Math.round(Date.now() - t0)}ms.`);
    console.log('Next: byai knowledge search "where is the entry point" | byai run "explain myproject"');
    return;
  }

  if (action === 'list') {
    const projects = await runtime.projects.list();
    if (projects.length === 0) {
      console.log('No projects yet. Create one with: byai project create <name>');
      return;
    }
    const rows = projects.map((p) => [p.name, String(p.files), p.hasPackageJson ? p.scripts.join(' ') : '-']);
    console.log(renderTable(['name', 'files', 'scripts'], rows));
    return;
  }

  if (action === 'create') {
    const name = requirePositional(args, 1, 'project name');
    const template = (flagString(args, 'template') ?? 'node') as 'node' | 'plain';
    const description = flagString(args, 'description');
    const created = await runtime.projects.create({ name, template, description });
    console.log(`Project created at ${created.path}`);
    console.log(`  ${created.files.join(', ')}`);
    console.log('Next: byai project test ' + created.name);
    return;
  }

  if (action === 'inspect') {
    const name = requirePositional(args, 1, 'project name');
    const info = await runtime.projects.inspect(name);
    const row = [info.name, info.path, String(info.hasPackageJson), info.scripts.join(' ')];
    console.log(renderTable(['name', 'path', 'package.json', 'scripts'], [row]));
    if (info.fileList.length) {
      console.log('\nFiles');
      for (const f of info.fileList) console.log(`  ${f}`);
    }
    return;
  }

  if (action === 'test' || action === 'build') {
    const name = requirePositional(args, 1, 'project name');
    const input = action === 'test' ? runtime.projects.testInput(name) : runtime.projects.buildInput(name);
    console.log(`Running \`${input.command}\` in ${input.project}...`);
    if (!(await confirm('Allow this command to run?', true))) {
      console.log('Cancelled.');
      return;
    }
    const result = await runtime.terminal.execute(
      { command: input.command, cwd: input.cwd, reason: `byai project ${action} ${name}` },
      async () => 'APPROVED'
    );
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    if (result.exitCode !== 0) process.exitCode = result.exitCode ?? 1;
    return;
  }

  throw new CliUsageError(`Unknown project action '${action}'. Use list | create | index <dir> | inspect | test | build.`);
}