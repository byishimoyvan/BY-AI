'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import * as React from 'react';
import { Suspense } from 'react';
import { Badge, Button, Card, EmptyState, Field, Input, Select } from '@/components/ui';

interface Project {
  id: string;
  name: string;
  description?: string;
  language: string | null;
  framework: string | null;
  repoUrl: string | null;
  path: string;
  fileCount: number;
  updatedAt: string;
  createdAt: string;
}

const EXAMPLES = [
  { name: 'http', label: 'HTTP Server', desc: 'Node.js HTTP server', lang: 'javascript' },
  { name: 'api', label: 'REST API', desc: 'Express REST API', lang: 'javascript' },
  { name: 'xlsx', label: 'Spreadsheet Tool', desc: 'Node.js spreadsheet processor', lang: 'javascript' },
  { name: 'ts', label: 'TypeScript Lib', desc: 'TypeScript library scaffold', lang: 'typescript' },
];

export default function ProjectsPage() {
  return (
    <Suspense fallback={<div className="text-sm text-muted">Loading projects…</div>}>
      <ProjectsContent />
    </Suspense>
  );
}

function ProjectsContent() {
  const params = useSearchParams();
  const router = useRouter();
  const [projects, setProjects] = React.useState<Project[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [showNew, setShowNew] = React.useState(!!params.get('new'));
  const [creating, setCreating] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [template, setTemplate] = React.useState('http');
  const [name, setName] = React.useState('');
  const [creatingResult, setCreatingResult] = React.useState<Project | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/projects');
      if (!res.ok) throw new Error('Failed to load projects');
      const data = await res.json();
      setProjects((data.projects ?? []).map((p: any) => ({ ...p, fileCount: p._count?.files ?? 0 })));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    load();
  }, [load]);

  const createProject = async () => {
    if (!name.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim() }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error?.message ?? 'Failed to create project');
      setCreatingResult(data.project);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Projects</h1>
          <p className="text-xs text-muted">Workspace projects · agent-generated and manually created</p>
        </div>
        <Button variant="gold" onClick={() => setShowNew(true)}>New Project</Button>
      </div>

      {error && <div className="mb-4 rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">{error}</div>}

      {loading ? (
        <div className="text-sm text-muted">Loading projects…</div>
      ) : projects.length === 0 ? (
        <EmptyState
          title="No projects yet"
          description="Create your first project, or ask the agent to build one in the chat."
          action={<Button variant="gold" onClick={() => setShowNew(true)}>New Project</Button>}
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {projects.map((p) => (
            <Link key={p.id} href={`/projects/${p.id}`} className="group">
              <Card className="h-full transition-colors hover:border-primary/40">
                <div className="p-4">
                  <div className="flex items-start justify-between">
                    <div>
                      <div className="text-sm font-semibold group-hover:text-primary">{p.name}</div>
                      <div className="mt-0.5 text-xs text-muted">{p.framework || p.language || 'unspecified'}</div>
                    </div>
                    <Badge tone="ok">project</Badge>
                  </div>
                  {p.description && <p className="mt-2 line-clamp-2 text-xs text-muted">{p.description}</p>}
                  <div className="mt-3 flex items-center justify-between border-t border-line pt-2 text-[11px] text-muted">
                    <span className="font-mono">{p.path}</span>
                    <span>{p.fileCount} files</span>
                  </div>
                </div>
              </Card>
            </Link>
          ))}
        </div>
      )}

      {/* New Project modal */}
      {showNew && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setShowNew(false)}>
          <div className="w-full max-w-md rounded-lg border border-line bg-[#131318] p-5" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-base font-semibold">New Project</h2>
            <p className="mt-1 text-xs text-muted">An initial scaffold (with a <code>server.js</code> entrypoint) is generated in <code>workspace/projects/</code>.</p>

            {creatingResult ? (
              <div className="mt-4">
                <div className="rounded-md border border-ok/30 bg-ok/5 px-3 py-2 text-sm text-ok">
                  Project <b>{creatingResult.name}</b> created at {creatingResult.path}
                </div>
                <div className="mt-4 flex gap-2">
                  <Button variant="gold" onClick={() => router.push(`/projects/${creatingResult.id}`)}>Open editor</Button>
                  <Button variant="outline" onClick={() => { setCreatingResult(null); setShowNew(false); }}>Done</Button>
                </div>
              </div>
            ) : (
              <div className="mt-4 space-y-4">
                <Field label="Project name">
                  <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="hello-agent" autoFocus />
                </Field>
                <Field label="Template">
                  <Select value={template} onChange={(e) => setTemplate(e.target.value)}>
                    {EXAMPLES.map((t) => (
                      <option key={t.name} value={t.name}>{t.label} — {t.desc}</option>
                    ))}
                  </Select>
                </Field>
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" onClick={() => setShowNew(false)}>Cancel</Button>
                  <Button variant="gold" disabled={!name.trim() || creating} onClick={createProject}>
                    {creating ? 'Creating…' : 'Create'}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}