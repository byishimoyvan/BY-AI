#!/usr/bin/env node
'use strict';
// BY AI local CLI bootstrap.
//
// Locates the project root from the byai bin location (cli/bin/../..), then
// spawns the CLI through tsx so TypeScript source and @by-ai-lab/* path
// aliases resolve against the project tsconfig regardless of the caller's
// working directory. BYAI_INVOKE_CWD preserves the real invocation directory
// so user-supplied paths can be resolved relative to where byai was run.
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const projectRoot = path.resolve(__dirname, '..', '..');
const tsxCli = path.join(projectRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const entry = path.join(projectRoot, 'cli', 'src', 'index.ts');

if (!fs.existsSync(tsxCli)) {
  console.error('[byai] tsx not found. Run `npm install` at the BY AI project root first.');
  console.error(`       expected tsx at: ${tsxCli}`);
  process.exit(1);
}

const invokeCwd = process.cwd();

const child = spawn(
  process.execPath,
  [tsxCli, entry, ...process.argv.slice(2)],
  {
    cwd: projectRoot,
    stdio: 'inherit',
    windowsHide: true,
    env: {
      ...process.env,
      BYAI_INVOKE_CWD: invokeCwd,
      BYAI_PROJECT_ROOT: projectRoot,
    },
  }
);

child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (err) => {
  console.error('[byai] failed to launch:', err.message);
  process.exit(1);
});