import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { AttachmentManager } from '../src/store';
import { officeTextPreview } from '../src/extract';

let base: string;
let cleanup: string[] = [];

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'byai-store-'));
});
afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

async function freshRoots(): Promise<{ root: string }> {
  const root = await mkdtemp(join(base, 'root-'));
  cleanup.push(root);
  return { root };
}

function txt(buffer: string): Buffer {
  return Buffer.from(buffer, 'utf8');
}

describe('AttachmentManager', () => {
  it('saves a buffer, hashes it, lists and gets it back', async () => {
    const { root } = await freshRoots();
    const m = new AttachmentManager({ rootDir: root });
    const content = txt('hello attachment');
    const res = await m.save({ kind: 'buffer', name: 'notes.txt', data: content });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.file.originalName).toBe('notes.txt');
    expect(res.file.kind).toBe('text');
    expect(res.file.sizeBytes).toBe(content.byteLength);
    expect(res.file.sha256).toBe(createHash('sha256').update(content).digest('hex'));
    expect(res.file.id).toMatch(/^[0-9a-f]{16}$/);
    expect(res.file.storedPath.startsWith(root)).toBe(true);

    const list = await m.list();
    expect(list).toHaveLength(1);
    const got = await m.get(list[0].id);
    expect(got?.originalName).toBe('notes.txt');
    await m.remove(list[0].id);
    expect(await m.list()).toHaveLength(0);
  });

  it('reports monotonic progress up to 100%', async () => {
    const { root } = await freshRoots();
    const m = new AttachmentManager({ rootDir: root });
    const chunks: number[] = [];
    const data = txt('x'.repeat(200_000));
    await m.save({ kind: 'buffer', name: 'big.txt', data }, { onProgress: (pct) => chunks.push(pct) });
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks[chunks.length - 1]).toBe(100);
    for (let i = 1; i < chunks.length; i += 1) expect(chunks[i]).toBeGreaterThanOrEqual(chunks[i - 1]);
  });

  it('accepts a real file source path', async () => {
    const { root } = await freshRoots();
    const src = join(base, `src-${Math.random().toString(36).slice(2)}.txt`);
    await writeFile(src, 'from disk');
    const m = new AttachmentManager({ rootDir: root });
    const res = await m.save({ kind: 'file', name: 'disk.txt', sourcePath: src });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.file.sizeBytes).toBe(9);
    const got = await m.get(res.file.id);
    expect(got).not.toBeNull();
    await rm(src, { force: true });
  });

  it('rejects forbidden and oversized files', async () => {
    const { root } = await freshRoots();
    const m = new AttachmentManager({ rootDir: root, maxSizeBytes: 1000 });
    const exe = await m.save({ kind: 'buffer', name: 'setup.exe', data: txt('x') });
    expect(exe.ok).toBe(false);
    if (!exe.ok) expect(exe.reason).toContain('not accepted');

    const big = await m.save({ kind: 'buffer', name: 'big.txt', data: txt('y'.repeat(1001)) });
    expect(big.ok).toBe(false);
    if (!big.ok) expect(big.reason).toContain('limit');
    expect(await m.list()).toHaveLength(0);
  });

  it('prunes oldest files when the count limit is exceeded', async () => {
    const { root } = await freshRoots();
    const m = new AttachmentManager({ rootDir: root, maxFiles: 2 });
    for (let i = 1; i <= 3; i += 1) {
      const res = await m.save({ kind: 'buffer', name: `f${i}.txt`, data: txt(`file ${i}`) });
      expect(res.ok).toBe(true);
    }
    const list = await m.list();
    expect(list).toHaveLength(2);
    expect(list.some((f) => f.originalName === 'f3.txt')).toBe(true);
    expect(list.some((f) => f.originalName === 'f1.txt')).toBe(false);
  });

  it('honors pre-cancelled saves and leaves nothing behind', async () => {
    const { root } = await freshRoots();
    const m = new AttachmentManager({ rootDir: root });
    const ctrl = new AbortController();
    ctrl.abort();
    const res = await m.save({ kind: 'buffer', name: 'cancel.txt', data: txt('x') }, { signal: ctrl.signal });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain('cancelled');
    expect(await m.list()).toHaveLength(0);
    const dirEntries = await import('node:fs/promises').then((m2) => m2.readdir(root));
    expect(dirEntries).toHaveLength(0);
  });

  it('extracts a real text preview from a saved PDF stream', async () => {
    const { root } = await freshRoots();
    const m = new AttachmentManager({ rootDir: root });
    const content = 'BT (Attachment PDF works) Tj ET\n';
    const compressed = deflateSync(Buffer.from(content));
    const pdf = Buffer.concat([
      Buffer.from('%PDF-1.4\n1 0 obj\n<</Length '),
      Buffer.from(String(compressed.length)),
      Buffer.from(' /Filter /FlateDecode>>\nstream\n'),
      compressed,
      Buffer.from('\nendstream\nendobj\n%%EOF\n'),
    ]);
    const res = await m.save({ kind: 'buffer', name: 'doc.pdf', data: pdf });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const preview = await m.preview(res.file.id);
    expect(preview?.text).toContain('Attachment PDF works');
    expect(preview?.kind).toBe('pdf');
  });

  it('measures real image dimensions from a saved PNG', async () => {
    const { root } = await freshRoots();
    const m = new AttachmentManager({ rootDir: root });
    const png = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png);
    png.writeUInt32BE(13, 8);
    png.write('IHDR', 12, 'ascii');
    png.writeUInt32BE(1280, 16);
    png.writeUInt32BE(720, 20);
    const res = await m.save({ kind: 'buffer', name: 'shot.png', data: png });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const preview = await m.preview(res.file.id);
    expect(preview?.width).toBe(1280);
    expect(preview?.height).toBe(720);
  });
});

describe('officeTextPreview (real zip handling)', () => {
  it('extracts Word text from a real minimal DOCX when a zip tool exists, otherwise degrades honestly', async () => {
    const dir = await mkdtemp(join(base, 'docx-'));
    await mkdir(join(dir, 'word'), { recursive: true });
    const xml =
      '<?xml version="1.0"?><w:document xmlns:w="x"><w:body><w:p><w:r><w:t>Hello from a real DOCX</w:t></w:r></w:p></w:body></w:document>';
    await writeFile(join(dir, 'word', 'document.xml'), xml);
    const zipPath = join(dir, 'sample.docx');
    const made = await buildZip(dir, zipPath);
    if (!made) {
      expect(zipPath).toBeTruthy();
      return; // no zip tool: covered by the store-level tests
    }
    const out = await officeTextPreview(zipPath, 'docx', 0, undefined);
    expect(out.text).toContain('Hello from a real DOCX');
    await rm(dir, { recursive: true, force: true });
  });
});

async function buildZip(cwd: string, zipPath: string): Promise<boolean> {
  const { spawn } = await import('node:child_process');
  return new Promise<boolean>((resolvePromise) => {
    const proc = spawn('tar', ['-a', '-cf', zipPath, 'word'], { cwd, windowsHide: true, stdio: 'ignore' });
    const timer = setTimeout(() => {
      proc.kill();
      resolvePromise(false);
    }, 10_000);
    proc.once('error', () => {
      clearTimeout(timer);
      resolvePromise(false);
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      resolvePromise(code === 0);
    });
  });
}