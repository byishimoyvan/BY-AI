'use client';

import * as React from 'react';
import { Badge, Button, Card, EmptyState, Field, Input, Select, Textarea } from '@/components/ui';

interface Source {
  id: string;
  name: string;
  type: string;
  content?: string | null;
  chunkCount?: number;
  createdAt: string;
  updatedAt: string;
}

interface Collection {
  id: string;
  name: string;
  description?: string | null;
}

const TYPES = ['pdf', 'txt', 'markdown', 'docx', 'code', 'url', 'notes'];

export default function KnowledgePage() {
  const [sources, setSources] = React.useState<Source[]>([]);
  const [collections, setCollections] = React.useState<Collection[]>([]);
  const [chunkCount, setChunkCount] = React.useState(0);
  const [loading, setLoading] = React.useState(true);
  const [showAdd, setShowAdd] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [name, setName] = React.useState('');
  const [type, setType] = React.useState('notes');
  const [content, setContent] = React.useState('');

  const load = React.useCallback(async () => {
    try {
      const res = await fetch('/api/knowledge');
      if (!res.ok) throw new Error('Failed to load knowledge base');
      const data = await res.json();
      setSources(data.sources ?? []);
      setCollections(data.collections ?? []);
      setChunkCount(data.chunkCount ?? 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    load();
  }, [load]);

  const add = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/knowledge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), type, content: content || undefined }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error?.message ?? 'Failed to add source');
      setName('');
      setContent('');
      setShowAdd(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Knowledge</h1>
          <p className="text-xs text-muted">Sources, collections and chunks the agent can search</p>
        </div>
        <Button variant="gold" onClick={() => setShowAdd(true)}>Add knowledge</Button>
      </div>

      {error && <div className="mb-4 rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">{error}</div>}

      <div className="mb-4 flex gap-4">
        <div className="rounded-md border border-line bg-panel px-3 py-2 text-xs text-muted">
          <span className="text-base font-semibold text-foreground">{sources.length}</span> sources
        </div>
        <div className="rounded-md border border-line bg-panel px-3 py-2 text-xs text-muted">
          <span className="text-base font-semibold text-foreground">{chunkCount}</span> chunks indexed
        </div>
        <div className="rounded-md border border-line bg-panel px-3 py-2 text-xs text-muted">
          <span className="text-base font-semibold text-foreground">{collections.length}</span> collections
        </div>
      </div>

      {showAdd && (
        <Card className="mb-6">
          <div className="p-5">
            <h3 className="mb-3 text-sm font-semibold">Add knowledge source</h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Name">
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="my-notes-topic" autoFocus />
              </Field>
              <Field label="Type">
                <Select value={type} onChange={(e) => setType(e.target.value)}>
                  {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </Select>
              </Field>
            </div>
            <div className="mt-4">
              <Field label="Content" hint="Stored as chunks for retrieval. Embedding vectors are generated in a later phase.">
                <Textarea rows={5} value={content} onChange={(e) => setContent(e.target.value)} placeholder="Paste notes, markdown or code…" />
              </Field>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setShowAdd(false)}>Cancel</Button>
              <Button variant="gold" disabled={busy || !name.trim()} onClick={add}>{busy ? 'Adding…' : 'Add'}</Button>
            </div>
          </div>
        </Card>
      )}

      {loading ? (
        <div className="text-sm text-muted">Loading…</div>
      ) : sources.length === 0 ? (
        <EmptyState
          title="No knowledge sources yet"
          description="Add notes, markdown, code or URLs to give BY AI searchable context."
          action={<Button variant="gold" onClick={() => setShowAdd(true)}>Add knowledge</Button>}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {sources.map((s) => (
            <Card key={s.id}>
              <div className="p-4">
                <div className="flex items-start justify-between">
                  <div className="text-sm font-semibold">{s.name}</div>
                  <Badge tone="gold">{s.type}</Badge>
                </div>
                <p className="mt-2 line-clamp-3 text-xs text-muted">
                  {s.content?.slice(0, 260) || 'No content'}
                </p>
                <div className="mt-3 flex items-center justify-between border-t border-line pt-2 text-[11px] text-muted">
                  <span>chunks: {s.chunkCount ?? '—'}</span>
                  <span>updated {new Date(s.updatedAt).toLocaleDateString()}</span>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {collections.length > 0 && (
        <div className="mt-8">
          <h2 className="mb-3 text-sm font-semibold">Collections</h2>
          <div className="grid gap-4 md:grid-cols-3">
            {collections.map((c) => (
              <Card key={c.id}>
                <div className="p-4">
                  <div className="text-sm font-semibold">{c.name}</div>
                  {c.description && <p className="mt-1 text-xs text-muted">{c.description}</p>}
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}