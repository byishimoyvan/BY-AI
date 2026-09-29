/** Attachment kinds that this package recognizes. */
export type AttachmentKind =
  | 'image'
  | 'pdf'
  | 'word'
  | 'excel'
  | 'powerpoint'
  | 'audio'
  | 'video'
  | 'text'
  | 'code'
  | 'json'
  | 'csv'
  | 'markdown'
  | 'archive'
  | 'other';

/** A stored attachment. `id` is a generated token, never a user-supplied path. */
export interface AttachmentFile {
  /** Stable short id used in every surface-facing contract. */
  id: string;
  /** Sanitized display name (original user name, cleaned). */
  originalName: string;
  /** Absolute path on disk, guaranteed inside the allowed root. */
  storedPath: string;
  /** Byte size as reported the moment the file was stored. */
  sizeBytes: number;
  /** MIME type derived from validation, not blindly trusted from the OS. */
  mimeType: string;
  /** Classified kind. */
  kind: AttachmentKind;
  /** Lowercase extension without the dot ('' when none). */
  extension: string;
  /** SHA-256 hex of the stored bytes, computed during save. */
  sha256: string;
  /** ISO timestamp of when the attachment was created. */
  createdAt: string;
}

export interface AttachmentSaveOptions {
  /** Aborts a save in progress; nothing is left behind. */
  signal?: AbortSignal;
  /** Called with the incremental percentage (0-100) and bytes copied. */
  onProgress?: (percent: number, bytes: number) => void;
}

/** A view model returned to surfaces for previews. */
export interface AttachmentPreview {
  id: string;
  originalName: string;
  kind: AttachmentKind;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
  /** Extracted text snippet for text-like kinds. */
  text?: string;
  /** Real measured dimensions for images. */
  width?: number;
  height?: number;
  /** Set when the preview was intentionally skipped or failed. */
  reason?: string;
  /** True when the extracted text was clipped to the preview limit. */
  truncated?: boolean;
}

export interface AttachmentManagerOptions {
  /** Where attachments may be stored. Never derived from a caller path. */
  rootDir: string;
  /** Hard per-file limit in bytes (default 50 MiB). */
  maxSizeBytes?: number;
  /** Hard filesystem cap in bytes (default 512 MiB). */
  maxTotalBytes?: number;
  /** Pin the maximum number of retained attachments (default 200). */
  maxFiles?: number;
  /** Maximum number of extracted text characters (default 64_000). */
  previewCharLimit?: number;
}