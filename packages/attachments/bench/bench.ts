import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { AttachmentManager } from '../src/store';
import { extractPreview } from '../src/extract';

/**
 * Phase 73 attachment path benchmark. Real numbers on this machine:
 * sequential small-file saves, a single larger streaming save, preview
 * extraction and list/get lookups.
 */
function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

function fmt(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${n.toFixed(2)}ms`;
}

async function main(): Promise<void> {
  const work = await mkdtemp(join(tmpdir(), 'byai-attach-bench-'));
  const src = join(work, 'src');
  const root = join(work, 'store');
  await mkdir(src, { recursive: true });

  // --- prepare fixtures ------------------------------------------------------
  const smallCount = 40;
  for (let i = 0; i < smallCount; i++) {
    const lines: string[] = [];
    for (let j = 0; j < 40; j++) lines.push(`note-${i}-line-${j} value=${i * j}`);
    await writeFile(join(src, `note-${String(i).padStart(2, '0')}.txt`), lines.join('\n'), 'utf8');
  }
  // A 5 MiB text file for the streaming hash + progress benchmark.
  await writeFile(join(src, 'big.log'), 'x'.repeat(5 * 1024 * 1024), 'utf8');

  // A tiny PNG for the dimensions benchmark.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFElEQVR42mP8z8AARMAgYmhoYGAAAAqwAAG0PK4WAAAAAElFTkSuQmCC',
    'base64'
  );
  await writeFile(join(src, 'tiny.png'), png);

  // A minimal FlateDecode PDF for the text-extraction benchmark.
  const pdfContent = 'BT /F1 12 Tf 100 700 Td (Hello PDF) Tj ET\nBT 100 680 Td [(Second) ( line)] TJ ET\n';
  const compressedPdf = deflateSync(Buffer.from(pdfContent));
  const pdf = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Page /Length '),
    Buffer.from(String(compressedPdf.length)),
    Buffer.from(' /Filter /FlateDecode >>\nstream\n'),
    compressedPdf,
    Buffer.from('\nendstream\nendobj\n%%EOF\n'),
  ]);
  await writeFile(join(src, 'sheet.pdf'), pdf);

  const manager = new AttachmentManager({ rootDir: root });

  // --- sequential small saves ------------------------------------------------
  const saveMs: number[] = [];
  for (let i = 0; i < smallCount; i++) {
    const name = `note-${String(i).padStart(2, '0')}.txt`;
    const t0 = performance.now();
    const res = await manager.save({ kind: 'file', name, sourcePath: join(src, name) });
    const ms = performance.now() - t0;
    if (!res.ok) throw new Error(`save failed: ${res.reason}`);
    saveMs.push(ms);
  }
  const sSorted = [...saveMs].sort((a, b) => a - b);
  console.log(`small file save (${smallCount} x ~1 KB): p50=${percentile(sSorted, 50).toFixed(2)}ms p95=${percentile(sSorted, 95).toFixed(2)}ms p99=${percentile(sSorted, 99).toFixed(2)}ms max=${sSorted[sSorted.length - 1].toFixed(2)}ms`);

  // --- single larger streaming save ------------------------------------------
  let callbacks = 0;
  const tBig = performance.now();
  const bigRes = await manager.save(
    { kind: 'file', name: 'big.log', sourcePath: join(src, 'big.log') },
    { onProgress: () => callbacks++ }
  );
  const bigMs = performance.now() - tBig;
  if (!bigRes.ok) throw new Error(`big save failed: ${bigRes.reason}`);
  const mbS = (5 / (bigMs / 1000));
  console.log(`5 MiB streaming save: total=${fmt(bigMs)} throughput=${mbS.toFixed(1)} MiB/s progressCallbacks=${callbacks} sha256=${bigRes.file.sha256.slice(0, 12)}\u2026`);

  // --- previews ----------------------------------------------------------------
  const pngRes = await manager.save({ kind: 'file', name: 'tiny.png', sourcePath: join(src, 'tiny.png') });
  const pdfRes = await manager.save({ kind: 'file', name: 'sheet.pdf', sourcePath: join(src, 'sheet.pdf') });
  if (!pngRes.ok) throw new Error(`png save failed: ${pngRes.reason}`);
  if (!pdfRes.ok) throw new Error(`pdf save failed: ${pdfRes.reason}`);

  const tText = performance.now();
  const txtId = (await manager.list()).find((f) => f.kind === 'text')?.id ?? '';
  const tp = await manager.preview(txtId);
  const textMs = performance.now() - tText;
  console.log(`text preview (store.preview): ${fmt(textMs)} chars=${tp?.text?.length ?? 0}`);

  const tPng = performance.now();
  const p = await manager.preview(pngRes.file.id);
  const pngMs = performance.now() - tPng;
  console.log(`png preview (real header): ${fmt(pngMs)} ${p?.width}\u00d7${p?.height}px`);

  const tPdf = performance.now();
  const d = await manager.preview(pdfRes.file.id);
  const pdfMs = performance.now() - tPdf;
  console.log(`pdf preview (flate decode): ${fmt(pdfMs)} text=${JSON.stringify((d?.text ?? '').slice(0, 40))}`);

  const tExtract = performance.now();
  await extractPreview(
    { sourcePath: join(src, 'big.log'), sizeBytes: 5 * 1024 * 1024, name: 'big.log', kind: 'text', mimeType: 'text/plain', sha256: 'x', createdAt: '', id: '' },
    { charLimit: 64_000 }
  );
  const extractMs = performance.now() - tExtract;
  console.log(`extractPreview 5 MiB text (bounded): ${fmt(extractMs)}`);

  // --- lookups ------------------------------------------------------------------
  const ids = (await manager.list()).map((f) => f.id);
  const tList0 = performance.now();
  for (let i = 0; i < 50; i++) await manager.list();
  const listTotal = performance.now() - tList0;
  console.log(`list(): ${fmt(listTotal / 50)}/call (50 calls)`);

  const tGet0 = performance.now();
  for (let i = 0; i < 50; i++) await manager.get(ids[i % ids.length]);
  const getTotal = performance.now() - tGet0;
  console.log(`get(id): ${fmt(getTotal / 50)}/call (50 calls)`);

  await rm(work, { recursive: true, force: true });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});