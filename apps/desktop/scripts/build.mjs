#!/usr/bin/env node
// BY AI desktop build.
//
// Three independent bundles, no bundler plugin chain:
//   dist/main/index.cjs      - Electron main process (CommonJS)
//   dist/preload/index.cjs   - contextBridge preload (CommonJS)
//   dist/renderer/renderer.js - sandboxed renderer (browser IIFE, no Node access)
//
// The main/preload bundles INLINE the @by-ai-lab/* workspace packages, so the
// build is self-contained: the packaged Windows app runs the very same BY AI
// runtime as the CLI, with no source tree, no tsx hook and no node_modules at
// runtime. There is still exactly ONE BY AI engine, not a second copy.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const src = path.join(appRoot, 'src');
const out = path.join(appRoot, 'dist');
const dev = process.argv.includes('--dev');

const shared = {
  bundle: true,
  logLevel: 'info',
  minify: !dev,
  sourcemap: dev ? 'inline' : false,
  legalComments: 'none',
  target: 'node20',
  define: { 'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production') },
};

function copyStatic() {
  const from = path.join(src, 'renderer');
  const to = path.join(out, 'renderer');
  fs.mkdirSync(to, { recursive: true });
  for (const file of ['index.html', 'styles.css']) {
    fs.copyFileSync(path.join(from, file), path.join(to, file));
  }
}

async function main() {
  fs.rmSync(out, { recursive: true, force: true });

  await build({
    ...shared,
    entryPoints: [path.join(src, 'main', 'index.ts')],
    outfile: path.join(out, 'main', 'index.cjs'),
    platform: 'node',
    format: 'cjs',
    // Bundle the BY AI workspace packages in. Only Electron stays external.
    external: ['electron'],
  });

  await build({
    ...shared,
    entryPoints: [path.join(src, 'main', 'runtime-entry.ts')],
    outfile: path.join(out, 'main', 'runtime.cjs'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  });

  await build({
    ...shared,
    entryPoints: [path.join(src, 'preload', 'index.ts')],
    outfile: path.join(out, 'preload', 'index.cjs'),
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  });

  await build({
    ...shared,
    entryPoints: [path.join(src, 'renderer', 'renderer.ts')],
    outfile: path.join(out, 'renderer', 'renderer.js'),
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
  });

  copyStatic();

  const main = path.join(out, 'main', 'index.cjs');
  const preload = path.join(out, 'preload', 'index.cjs');
  const renderer = path.join(out, 'renderer', 'renderer.js');
  for (const [label, file] of [
    ['main', main],
    ['preload', preload],
    ['renderer', renderer],
  ]) {
    if (!fs.existsSync(file)) throw new Error(`BY AI desktop build: ${label} bundle missing at ${file}`);
    const kb = (fs.statSync(file).size / 1024).toFixed(1);
    console.log(`  [ok] ${label.padEnd(8)} ${path.relative(appRoot, file)} (${kb} kB)`);
  }
  console.log('BY AI desktop build complete.');
}

main().catch((err) => {
  console.error('BY AI desktop build failed:', err?.message ?? err);
  process.exit(1);
});
