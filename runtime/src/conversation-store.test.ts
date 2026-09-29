import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import { ConversationStore, MAX_MESSAGES, MAX_TITLE_CHARS } from './conversation-store';
import { loadConfig } from './config';

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byai-conv-'));
  file = path.join(dir, 'conversations.json');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('ConversationStore', () => {
  it('creates a conversation and lists it', () => {
    const store = new ConversationStore(file);
    const created = store.create();
    expect(created.title).toBe('New chat');
    expect(created.messages).toEqual([]);
    const list = store.list();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(created.id);
  });

  it('survives a restart: history is reloaded from disk', () => {
    const first = new ConversationStore(file);
    const convo = first.create('Project notes');
    first.append(convo.id, { role: 'user', content: 'remember the milk' });
    first.append(convo.id, { role: 'assistant', content: 'noted' });

    // A brand new instance = a fresh app launch.
    const second = new ConversationStore(file);
    const reopened = second.get(convo.id);
    expect(reopened).not.toBeNull();
    expect(reopened?.messages).toHaveLength(2);
    expect(reopened?.messages[0].content).toBe('remember the milk');
    expect(second.list()[0].title).toBe('Project notes');
  });

  it('names the conversation after the first user message', () => {
    const store = new ConversationStore(file);
    const convo = store.create();
    store.append(convo.id, { role: 'user', content: 'How do I install BY AI?\nOn Windows' });
    expect(store.get(convo.id)?.title).toBe('How do I install BY AI?');
  });

  it('does not overwrite a title the user set explicitly', () => {
    const store = new ConversationStore(file);
    const convo = store.create('My title');
    store.append(convo.id, { role: 'user', content: 'something else entirely' });
    expect(store.get(convo.id)?.title).toBe('My title');
  });

  it('truncates a very long derived title', () => {
    const store = new ConversationStore(file);
    const convo = store.create();
    store.append(convo.id, { role: 'user', content: 'x'.repeat(500) });
    const title = store.get(convo.id)?.title ?? '';
    expect(title.length).toBeLessThanOrEqual(MAX_TITLE_CHARS);
  });

  it('renames and deletes', () => {
    const store = new ConversationStore(file);
    const convo = store.create();
    store.rename(convo.id, '  Renamed chat  ');
    expect(store.get(convo.id)?.title).toBe('Renamed chat');
    expect(store.remove(convo.id)).toBe(true);
    expect(store.get(convo.id)).toBeNull();
    expect(store.remove(convo.id)).toBe(false);
  });

  it('throws a clear error for a missing conversation', () => {
    const store = new ConversationStore(file);
    expect(() => store.append('nope', { role: 'user', content: 'hi' })).toThrow(/No such conversation/);
    expect(() => store.rename('nope', 'x')).toThrow(/No such conversation/);
    expect(() => store.exportText('nope')).toThrow(/No such conversation/);
  });

  /**
   * Security: a pasted credential must never be written to disk in plaintext.
   */
  it('redacts secrets before writing a message', () => {
    const store = new ConversationStore(file);
    const convo = store.create();
    const message = store.append(convo.id, {
      role: 'user',
      content: 'my key is sk-abcdefghijklmnopqrstuvwxyz012345 and token=supersecretvalue123',
    });
    expect(message.content).not.toContain('sk-abcdefghijklmnopqrstuvwxyz012345');
    expect(message.content).toContain('[REDACTED]');
    const onDisk = fs.readFileSync(file, 'utf-8');
    expect(onDisk).not.toContain('sk-abcdefghijklmnopqrstuvwxyz012345');
    expect(onDisk).not.toContain('supersecretvalue123');
  });

  it('classifies attachments by type and keeps their metadata', () => {
    const store = new ConversationStore(file);
    const convo = store.create();
    const message = store.append(convo.id, {
      role: 'user',
      content: 'look at this',
      attachments: [
        { path: 'C:/docs/report.pdf', name: '', kind: 'pdf' as never, sizeBytes: 1024 },
        { path: 'C:/pics/shot.png', name: '', kind: 'image' as never, sizeBytes: 2048 },
      ],
    });
    expect(message.attachments?.[0]).toMatchObject({ name: 'report.pdf', kind: 'pdf', sizeBytes: 1024 });
    expect(message.attachments?.[1]).toMatchObject({ name: 'shot.png', kind: 'image', sizeBytes: 2048 });
  });

  it('links a message back to the agent task that produced it', () => {
    const store = new ConversationStore(file);
    const convo = store.create();
    const message = store.append(convo.id, {
      role: 'assistant',
      content: 'done',
      taskId: 'task-123',
    });
    expect(message.taskId).toBe('task-123');
  });

  it('searches titles and message content', () => {
    const store = new ConversationStore(file);
    const a = store.create('Budget planning');
    store.append(a.id, { role: 'user', content: 'quarterly numbers' });
    const b = store.create('Groceries');
    store.append(b.id, { role: 'user', content: 'buy milk and budget for it' });

    // Both match, ordered most recently updated first (b was updated last).
    expect(store.search('budget').map((c) => c.id)).toEqual([b.id, a.id]);
    expect(store.search('GROCERIES').map((c) => c.id)).toEqual([b.id]);
    expect(store.search('nothing here')).toEqual([]);
    expect(store.search('   ').length).toBe(2);
  });

  it('lists most recently updated first', () => {
    const store = new ConversationStore(file);
    const a = store.create('first');
    store.append(a.id, { role: 'user', content: 'a' });
    const b = store.create('second');
    store.append(b.id, { role: 'user', content: 'b' });
    expect(store.list().map((c) => c.id)).toEqual([b.id, a.id]);
  });

  it('exports a conversation as readable text including attachments', () => {
    const store = new ConversationStore(file);
    const convo = store.create('Export me');
    store.append(convo.id, {
      role: 'user',
      content: 'what is in this file?',
      attachments: [{ path: 'C:/docs/a.pdf', name: 'a.pdf', kind: 'pdf', sizeBytes: 10 }],
    });
    const text = store.exportText(convo.id);
    expect(text).toContain('# Export me');
    expect(text).toContain('what is in this file?');
    expect(text).toContain('[attached: a.pdf (pdf, 10 bytes)]');
  });

  it('caps message content length', () => {
    const store = new ConversationStore(file);
    const convo = store.create();
    const message = store.append(convo.id, { role: 'user', content: 'y'.repeat(50_000) });
    expect(message.content.length).toBe(20_000);
  });

  it('keeps memory bounded when a chat loop runs away', () => {
    const store = new ConversationStore(file);
    const convo = store.create();
    for (let i = 0; i < MAX_MESSAGES + 25; i += 1) {
      store.append(convo.id, { role: 'user', content: `message ${i}` });
    }
    const record = store.get(convo.id);
    expect(record?.messages.length).toBeLessThanOrEqual(MAX_MESSAGES);
    // The newest message must still be there, and the oldest is kept.
    expect(record?.messages[record.messages.length - 1].content).toBe(`message ${MAX_MESSAGES + 24}`);
  });

  it('starts empty but does not throw when the file is corrupt', () => {
    fs.writeFileSync(file, '{ this is not json', 'utf-8');
    const store = new ConversationStore(file);
    expect(store.list()).toEqual([]);
    // And it recovers: a new conversation can be created and persisted.
    const convo = store.create('after corruption');
    expect(new ConversationStore(file).get(convo.id)).not.toBeNull();
  });

  it('leaves no temp files behind after saving', () => {
    const store = new ConversationStore(file);
    const convo = store.create();
    store.append(convo.id, { role: 'user', content: 'hello' });
    const leftovers = fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
  });

  it('clearAll removes everything and reports the count', () => {
    const store = new ConversationStore(file);
    store.create('a');
    store.create('b');
    expect(store.clearAll()).toBe(2);
    expect(store.list()).toEqual([]);
    expect(new ConversationStore(file).list()).toEqual([]);
  });
});

/**
 * Wiring: the runtime must hand the store a path inside the workspace, so a
 * fresh install (no database configured) still has durable history.
 */
describe('conversation storage wiring', () => {
  it('places transcripts inside the configured workspace', () => {
    const workspace = path.join(os.tmpdir(), `byai-ws-${randomUUID()}`);
    try {
      const cfg = loadConfig({ BYAI_WORKSPACE_ROOT: workspace });
      expect(cfg.conversationsFile.startsWith(cfg.workspaceRoot)).toBe(true);
      expect(path.basename(cfg.conversationsFile)).toBe('conversations.json');

      // The store creates its own directory, so an install with no pre-made
      // data folder still works.
      const store = new ConversationStore(cfg.conversationsFile);
      const convo = store.create('from config');
      store.append(convo.id, { role: 'user', content: 'hello' });
      expect(fs.existsSync(cfg.conversationsFile)).toBe(true);
      expect(new ConversationStore(cfg.conversationsFile).list()).toHaveLength(1);
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('keeps two workspaces completely separate', () => {
    const a = fs.mkdtempSync(path.join(os.tmpdir(), 'byai-ws-a-'));
    const b = fs.mkdtempSync(path.join(os.tmpdir(), 'byai-ws-b-'));
    try {
      new ConversationStore(loadConfig({ BYAI_WORKSPACE_ROOT: a }).conversationsFile).create('only in a');
      expect(new ConversationStore(loadConfig({ BYAI_WORKSPACE_ROOT: b }).conversationsFile).list()).toEqual([]);
    } finally {
      fs.rmSync(a, { recursive: true, force: true });
      fs.rmSync(b, { recursive: true, force: true });
    }
  });
});
