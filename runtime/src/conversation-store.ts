import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { SecretRedactor } from '@by-ai-lab/security';

/**
 * Durable conversation history.
 *
 * Until now a chat existed only as renderer memory, so closing the window threw
 * every conversation away. This store keeps transcripts in the workspace so a
 * conversation can be reopened, renamed, searched and exported, and so BY AI
 * can show what was actually said instead of guessing.
 *
 * Design rules:
 *  - Plain JSON, no database required: the product must work on a fresh install
 *    with nothing configured (the doctor already reports "NOT CONFIGURED" for
 *    the DB, and that must not be a reason to lose the user's work).
 *  - Atomic writes: a new file is written beside the target and renamed, so a
 *    crash or power loss mid-save can never leave a half-written transcript.
 *  - Bounded growth, so an accidental loop cannot fill the disk.
 *  - Secrets are redacted before anything is written. If a user pastes an API
 *    key into a chat, it must not end up sitting in plaintext on disk.
 */

export type MessageRole = 'user' | 'assistant' | 'system' | 'tool';

export interface ConversationAttachment {
  /** Absolute path the user attached. */
  path: string;
  name: string;
  kind: 'file' | 'pdf' | 'image' | 'other';
  sizeBytes: number;
}

export interface ConversationMessage {
  id: string;
  role: MessageRole;
  content: string;
  at: string;
  /** Set when the message came from an agent task, for traceability. */
  taskId?: string | null;
  attachments?: ConversationAttachment[];
}

export interface ConversationRecord {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ConversationMessage[];
}

/** A conversation without its messages, for cheap list rendering. */
export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  lastMessage: string;
}

export interface AppendMessageInput {
  role: MessageRole;
  content: string;
  taskId?: string | null;
  attachments?: ConversationAttachment[];
}

/** Guards against unbounded disk use from a runaway chat loop. */
export const MAX_CONVERSATIONS = 200;
export const MAX_MESSAGES = 500;
export const MAX_CONTENT_CHARS = 20_000;
export const MAX_TITLE_CHARS = 60;

function kindForFile(file: string): ConversationAttachment['kind'] {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'].includes(ext)) return 'image';
  if (ext === '') return 'other';
  return 'file';
}

/** Builds a human title from the first thing the user said. */
function deriveTitle(content: string): string {
  const firstLine = content.split(/\r?\n/).find((line) => line.trim().length > 0) ?? 'New chat';
  const clean = firstLine.trim();
  return clean.length > MAX_TITLE_CHARS ? `${clean.slice(0, MAX_TITLE_CHARS - 1)}…` : clean;
}

function summarise(record: ConversationRecord): ConversationSummary {
  const last = record.messages[record.messages.length - 1];
  return {
    id: record.id,
    title: record.title,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    messageCount: record.messages.length,
    lastMessage: last ? last.content.slice(0, 160) : '',
  };
}

export class ConversationStore {
  private records: ConversationRecord[] = [];
  private loaded = false;

  constructor(private readonly filePath: string) {}

  get file(): string {
    return this.filePath;
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
        if (Array.isArray(parsed?.conversations)) {
          this.records = parsed.conversations.filter(
            (r: unknown): r is ConversationRecord =>
              !!r && typeof r === 'object' && typeof (r as ConversationRecord).id === 'string'
          );
        }
      }
    } catch {
      // A corrupt transcript file must not stop BY AI from starting: the user
      // can still chat, and the bad file is left on disk for diagnosis.
      this.records = [];
    }
  }

  private persist(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.conversations-${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(tmp, JSON.stringify({ conversations: this.records }), 'utf-8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* best effort */
      }
    }
  }

  private prune(): void {
    // Drop the oldest conversations past the cap.
    if (this.records.length > MAX_CONVERSATIONS) {
      const sorted = [...this.records].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
      this.records = sorted.slice(sorted.length - MAX_CONVERSATIONS);
    }
    for (const record of this.records) {
      if (record.messages.length > MAX_MESSAGES) {
        // Keep the opening message (it carries the title's meaning) and the
        // most recent ones.
        record.messages = [record.messages[0], ...record.messages.slice(-(MAX_MESSAGES - 1))];
      }
    }
  }

  list(): ConversationSummary[] {
    this.ensureLoaded();
    return [...this.records]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(summarise);
  }

  get(id: string): ConversationRecord | null {
    this.ensureLoaded();
    return this.records.find((r) => r.id === id) ?? null;
  }

  create(title?: string): ConversationRecord {
    this.ensureLoaded();
    const now = new Date().toISOString();
    const record: ConversationRecord = {
      id: randomUUID(),
      title: title?.trim() || 'New chat',
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    this.records.push(record);
    this.prune();
    this.persist();
    return record;
  }

  /**
   * Appends a message. Content is redacted and length-capped on the way in, so
   * what lands on disk is safe to keep and bounded in size.
   */
  append(id: string, input: AppendMessageInput): ConversationMessage {
    this.ensureLoaded();
    const record = this.get(id);
    if (!record) throw new Error(`No such conversation: ${id}`);
    const content = SecretRedactor.redactString(input.content ?? '').slice(0, MAX_CONTENT_CHARS);
    const message: ConversationMessage = {
      id: randomUUID(),
      role: input.role,
      content,
      at: new Date().toISOString(),
      taskId: input.taskId ?? null,
      attachments: (input.attachments ?? []).map((a) => ({
        path: a.path,
        name: a.name || path.basename(a.path),
        kind: a.kind ?? kindForFile(a.path),
        sizeBytes: Number(a.sizeBytes) || 0,
      })),
    };
    record.messages.push(message);
    // The first user message names the conversation, unless it was renamed.
    if (record.messages.filter((m) => m.role === 'user').length === 1 && record.title === 'New chat') {
      record.title = deriveTitle(content);
    }
    record.updatedAt = message.at;
    this.prune();
    this.persist();
    return message;
  }

  rename(id: string, title: string): ConversationRecord {
    this.ensureLoaded();
    const record = this.get(id);
    if (!record) throw new Error(`No such conversation: ${id}`);
    const clean = SecretRedactor.redactString(title ?? '').trim();
    record.title = (clean || 'Untitled chat').slice(0, MAX_TITLE_CHARS);
    record.updatedAt = new Date().toISOString();
    this.persist();
    return record;
  }

  remove(id: string): boolean {
    this.ensureLoaded();
    const before = this.records.length;
    this.records = this.records.filter((r) => r.id !== id);
    if (this.records.length === before) return false;
    this.persist();
    return true;
  }

  /** Case-insensitive search across titles and message content. */
  search(query: string, limit = 25): ConversationSummary[] {
    this.ensureLoaded();
    const needle = query.trim().toLowerCase();
    if (!needle) return this.list().slice(0, limit);
    return [...this.records]
      .filter(
        (r) =>
          r.title.toLowerCase().includes(needle) ||
          r.messages.some((m) => m.content.toLowerCase().includes(needle))
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit)
      .map(summarise);
  }

  /** Plain-text export of one conversation, for sharing or backup. */
  exportText(id: string): string {
    const record = this.get(id);
    if (!record) throw new Error(`No such conversation: ${id}`);
    const lines = [`# ${record.title}`, `Created: ${record.createdAt}`, `Updated: ${record.updatedAt}`, ''];
    for (const m of record.messages) {
      lines.push(`## ${m.role} - ${m.at}`);
      for (const a of m.attachments ?? []) lines.push(`[attached: ${a.name} (${a.kind}, ${a.sizeBytes} bytes)]`);
      lines.push(m.content, '');
    }
    return lines.join('\n');
  }

  clearAll(): number {
    this.ensureLoaded();
    const removed = this.records.length;
    this.records = [];
    if (removed > 0) this.persist();
    return removed;
  }
}
