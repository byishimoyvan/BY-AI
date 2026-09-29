import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve, sep } from 'node:path';
import type { AttachmentFile, AttachmentManagerOptions, AttachmentPreview, AttachmentSaveOptions } from './types';
import { extractPreview } from './extract';
import { sanitizeName, validateByName } from './validate';

const INDEX_FILE = 'index.json';

export type SaveSource =
  | { kind: 'buffer'; name: string; data: Uint8Array }
  | { kind: 'file'; name: string; sourcePath: string };

function newId(): string {
  return randomBytes(8).toString('hex');
}

/**
 * Local, bounded attachment store. All paths it produces are generated ids and
 * are guaranteed to live under `rootDir`; caller-supplied names are sanitized
 * and only used for display.
 */
export class AttachmentManager {
  private readonly root: string;
  private readonly maxSizeBytes: number;
  private readonly maxTotalBytes: number;
  private readonly maxFiles: number;
  private readonly previewCharLimit: number;
  private files: AttachmentFile[] = [];
  private ready: Promise<void>;

  constructor(options: AttachmentManagerOptions) {
    this.root = resolve(options.rootDir);
    this.maxSizeBytes = options.maxSizeBytes ?? 50 * 1024 * 1024;
    this.maxTotalBytes = options.maxTotalBytes ?? 512 * 1024 * 1024;
    this.maxFiles = options.maxFiles ?? 200;
    this.previewCharLimit = options.previewCharLimit ?? 64_000;
    this.ready = this.init();
  }

  private async init(): Promise<void> {
    await mkdir(this.root, { recursive: true });
    try {
      const raw = await readFile(join(this.root, INDEX_FILE), 'utf8');
      const parsed = JSON.parse(raw) as { files?: AttachmentFile[] };
      if (Array.isArray(parsed.files)) {
        this.files = parsed.files.filter(
          (f) => f && typeof f.id === 'string' && typeof f.storedPath === 'string' && this.isInside(f.storedPath)
        );
      }
    } catch {
      this.files = [];
    }
  }

  private isInside(p: string): boolean {
    const rp = resolve(p);
    return rp === this.root || rp.startsWith(this.root + sep);
  }

  private async persist(): Promise<void> {
    const tmp = join(this.root, `.${INDEX_FILE}.tmp`);
    await writeFile(tmp, JSON.stringify({ files: this.files }, null, 2), 'utf8');
    await rename(tmp, join(this.root, INDEX_FILE));
  }

  async list(): Promise<AttachmentFile[]> {
    await this.ready;
    return [...this.files].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  }

  async get(id: string): Promise<AttachmentFile | null> {
    await this.ready;
    return this.files.find((f) => f.id === id) ?? null;
  }

  private removeRecord(index: number): Promise<void> {
    const [removed] = this.files.splice(index, 1);
    const task = removed
      ? rm(removed.storedPath, { force: true }).catch(() => undefined)
      : Promise.resolve();
    return this.persist().then(() => task);
  }

  /** Delete an attachment; harmless no-op for unknown ids. */
  async remove(id: string): Promise<boolean> {
    await this.ready;
    const i = this.files.findIndex((f) => f.id === id);
    if (i < 0) return false;
    await this.removeRecord(i);
    return true;
  }

  private prune(excludeIds: Set<string>): Promise<void> {
    let totalBytes = this.files.reduce((sum, f) => sum + f.sizeBytes, 0);
    let changed = false;
    for (let i = this.files.length - 1; i >= 0; i -= 1) {
      const f = this.files[i];
      const overflow = totalBytes > this.maxTotalBytes || this.files.length > this.maxFiles;
      if (!overflow) break;
      if (excludeIds.has(f.id)) continue;
      totalBytes -= f.sizeBytes;
      this.files.splice(i, 1);
      void rm(f.storedPath, { force: true }).catch(() => undefined);
      changed = true;
    }
    return changed ? this.persist() : Promise.resolve();
  }

  /**
   * Save a file into the store (streamed, hashed, cancellable). Returns the new
   * attachment record or a rejection reason. Never leaves partial files behind.
   */
  async save(source: SaveSource, options: AttachmentSaveOptions = {}): Promise<{ ok: true; file: AttachmentFile } | { ok: false; reason: string }> {
    await this.ready;
    const name = sanitizeName(source.name || basename(source.kind === 'file' ? source.sourcePath : source.name));
    const stat = source.kind === 'file' ? await statSafe(source.sourcePath) : null;
    if (stat && !stat.ok) return { ok: false, reason: stat.error };
    const sizeBytes = stat ? stat.size : source.kind === 'buffer' ? source.data.byteLength : 0;

    const validation = validateByName(name, sizeBytes, this.maxSizeBytes);
    if (!validation.ok) return { ok: false, reason: validation.reason };

    const id = newId();
    const extension = validation.extension ? `.${validation.extension}` : '';
    const storedPath = join(this.root, `${id}${extension}`);
    const hash = createHash('sha256');

    const updateProgress = (written: number): void => {
      if (typeof options.onProgress === 'function' && sizeBytes > 0) {
        options.onProgress(Math.min(100, Math.floor((written / sizeBytes) * 100) + 1), written);
      }
    };

    const abort = (err: unknown): { ok: false; reason: string } => {
      void rm(storedPath, { force: true }).catch(() => undefined);
      return { ok: false, reason: err instanceof Error && 'cancelled' in err ? 'the upload was cancelled' : err instanceof Error ? err.message : 'could not store the file' };
    };

    try {
      if (source.kind === 'buffer') {
        throwIfAborted(options.signal);
        hash.update(Buffer.from(source.data));
        await writeFile(storedPath, Buffer.from(source.data));
        updateProgress(source.data.byteLength);
      } else {
        const rs = createReadStream(source.sourcePath);
        const ws = createWriteStream(storedPath);
        let written = 0;
        let lastPct = -1;
        await new Promise<void>((resolvePromise, rejectPromise) => {
          rs.on('data', (chunk: string | Buffer) => {
            throwIfAborted(options.signal);
            const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            hash.update(data);
            written += data.length;
            const pct = Math.floor((written / sizeBytes) * 100);
            if (pct !== lastPct) {
              lastPct = pct;
              updateProgress(written);
            }
          });
          rs.on('error', (err) => rejectPromise(err));
          ws.on('error', (err) => {
            void rm(storedPath, { force: true }).catch(() => undefined);
            rejectPromise(err);
          });
          ws.on('finish', () => resolvePromise());
          rs.pipe(ws);
        });
      }

      const file: AttachmentFile = {
        id,
        originalName: name,
        storedPath,
        sizeBytes,
        mimeType: validation.mimeType,
        kind: validation.kind,
        extension: validation.extension || extname(name).slice(1).toLowerCase(),
        sha256: hash.digest('hex'),
        createdAt: new Date().toISOString(),
      };
      this.files.unshift(file);
      await this.persist();
      await this.prune(new Set([id]));
      return { ok: true, file };
    } catch (err) {
      return abort(err);
    }
  }

  /** Build the preview a surface can render (extracted text / dimensions / honest reason). */
  async preview(id: string, options: AttachmentSaveOptions = {}): Promise<AttachmentPreview | null> {
    await this.ready;
    const file = this.files.find((f) => f.id === id);
    if (!file) return null;
    if (file.kind === 'other' || file.kind === 'archive' || file.kind === 'audio' || file.kind === 'video') {
      return {
        id: file.id,
        originalName: file.originalName,
        kind: file.kind,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
        createdAt: file.createdAt,
        reason: file.kind === 'archive' ? 'no text preview for archives' : 'no text preview for this media type',
      };
    }
    return extractPreview(
      {
        id: file.id,
        name: file.originalName,
        sourcePath: file.storedPath,
        sizeBytes: file.sizeBytes,
        kind: file.kind,
        mimeType: file.mimeType,
        sha256: file.sha256,
        createdAt: file.createdAt,
        signal: options.signal,
      },
      { charLimit: this.previewCharLimit }
    );
  }

  /** Total bytes retained (used by the progress meter and pruning tests). */
  async totalBytes(): Promise<number> {
    await this.ready;
    return this.files.reduce((sum, f) => sum + f.sizeBytes, 0);
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const e = new Error('cancelled');
    (e as Error & { cancelled?: boolean }).cancelled = true;
    throw e;
  }
}

async function statSafe(p: string): Promise<{ ok: true; size: number } | { ok: false; error: string }> {
  try {
    const s = await import('node:fs/promises').then((m) => m.stat(p));
    if (!s.isFile()) return { ok: false, error: 'the path is not a file' };
    return { ok: true, size: s.size };
  } catch {
    return { ok: false, error: 'the source file could not be read' };
  }
}