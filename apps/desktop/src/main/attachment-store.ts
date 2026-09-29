import { basename, join } from 'node:path';
import { AttachmentManager, type AttachmentFile } from '@by-ai-lab/attachments';
import type { DesktopAttachmentPreview, DesktopAttachmentView } from '../shared/contract';
import { WORKSPACE_ROOT } from './env';

let manager: AttachmentManager | null = null;

/**
 * One shared attachment store for the whole desktop app. Rooted under the
 * runtime workspace, so a packaged install keeps its files in the roaming
 * data dir and a dev checkout keeps them in the repo workspace.
 */
export function attachmentManager(): AttachmentManager {
  if (!manager) {
    manager = new AttachmentManager({ rootDir: join(WORKSPACE_ROOT, 'attachments') });
  }
  return manager;
}

/** Map a stored record to the view the renderer is allowed to see. */
export function toAttachmentView(f: AttachmentFile): DesktopAttachmentView {
  return {
    id: f.id,
    name: f.originalName,
    path: f.storedPath,
    kind: f.kind,
    mimeType: f.mimeType,
    sizeBytes: f.sizeBytes,
    sha256: f.sha256,
    createdAt: f.createdAt,
  };
}

export function toAttachmentPreview(f: DesktopAttachmentPreview): DesktopAttachmentPreview {
  return f;
}

export function displayNameFor(path: string): string {
  return basename(path);
}