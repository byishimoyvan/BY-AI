'use client';

import { useParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import * as React from 'react';
import { Badge, Button, Card, EmptyState, StatusDot } from '@/components/ui';

const Monaco = dynamic(() => import('@monaco-editor/react'), { ssr: false, loading: () => <div className="p-4 text-xs text-muted">Loading editor…</div> });

interface ProjectFile {
  id: string;
  path: string;
  content: string | null;
  language: string | null;
  modified: boolean;
  lastModified: string;
}

interface ProjectDetail {
  id: string;
  name: string;
  description?: string;
  path: string;
  language: string | null;
  framework: string | null;
  repoUrl: string | null;
  files: ProjectFile[];
}

const LANG_MAP: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  json: 'json',
  md: 'markdown',
  css: 'css',
  html: 'html',
  prisma: 'prisma',
  sql: 'sql',
  sh: 'shell',
  yml: 'yaml',
  yaml: 'yaml',
  txt: 'plaintext',
  env: 'plaintext',
};

function langOf(path: string) {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return LANG_MAP[ext] ?? 'plaintext';
}

export default function ProjectDetailPage() {
  const params = useParams<{ id: string }>();
  const [project, setProject] = React.useState<ProjectDetail | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState<string | null>(null);
  const [runningTests, setRunningTests] = React.useState(false);
  const [testResult, setTestResult] = React.useState<{ success: boolean; output: string } | null>(null);

  React.useEffect(() => {
    let mounted = true;
    fetch(`/api/projects/${params.id}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Failed to load project'))))
      .then((data) => {
        if (!mounted || !data.success) return;
        setProject(data.project);
        if (data.project.files?.length) setSelected(data.project.files[0].path);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => mounted && setLoading(false));
    return () => {
      mounted = false;
    };
  }, [params.id]);

  const runTests = async () => {
    setRunningTests(true);
    setTestResult(null);
    try {
      const res = await fetch('/api/tools/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool: 'projects.test', input: { projectId: params.id } }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error?.message ?? 'Test run failed');
      setTestResult({ success: !data.result?.failed, output: data.result?.result ?? 'No output' });
    } catch (e) {
      setTestResult({ success: false, output: e instanceof Error ? e.message : String(e) });
    } finally {
      setRunningTests(false);
    }
  };

  if (loading) return <div className="text-sm text-muted">Loading project…</div>;
  if (error) return <div className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">{error}</div>;
  if (!project) return <EmptyState title="Project not found" />;

  const file = project.files.find((f) => f.path === selected) ?? project.files[0];

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{project.name}</h1>
          <p className="text-xs text-muted">
            {project.framework || project.language || 'unspecified'} · <code>{project.path}</code>
            {project.repoUrl ? ` · ${project.repoUrl}` : ''}
          </p>
          {project.description && <p className="mt-1 text-xs text-muted">{project.description}</p>}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={runTests} disabled={runningTests}>
            {runningTests ? 'Running…' : 'Run tests'}
          </Button>
          <Badge tone="ok">{project.files.length} files</Badge>
        </div>
      </div>

      {testResult && (
        <div className={`mb-4 rounded-md border px-3 py-2 text-sm ${testResult.success ? 'border-ok/30 bg-ok/5 text-ok' : 'border-danger/30 bg-danger/5 text-danger'}`}>
          <pre className="whitespace-pre-wrap font-mono text-[11px]">{testResult.output}</pre>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
        <Card className="overflow-hidden">
          <div className="border-b border-line px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted">Files</div>
          <ul className="max-h-[60vh] overflow-y-auto p-1.5">
            {project.files.length === 0 && <li className="px-3 py-2 text-xs text-muted">No files recorded. Ask the agent to scaffold this project in chat.</li>}
            {project.files.map((f) => (
              <li key={f.id}>
                <button
                  onClick={() => setSelected(f.path)}
                  className={`flex w-full items-center gap-1.5 truncate rounded px-2.5 py-1.5 text-left font-mono text-[12px] ${
                    selected === f.path ? 'bg-primary/10 text-primary' : 'text-muted hover:bg-line/50 hover:text-foreground'
                  }`}
                >
                  <span className="text-[9px] text-[#4a4a55]">◇</span>
                  <span className="truncate">{f.path}</span>
                  {f.modified && <span className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />}
                </button>
              </li>
            ))}
          </ul>
        </Card>

        <Card className="overflow-hidden">
          {file ? (
            <>
              <div className="flex items-center justify-between border-b border-line px-3 py-2">
                <span className="font-mono text-xs">{file.path}</span>
                <span className="flex items-center gap-1.5 text-[11px] text-muted">
                  <StatusDot tone="ok" /> {langOf(file.path)}
                  {file.modified && <span className="text-primary">· modified</span>}
                </span>
              </div>
              <div className="h-[62vh]">
                <Monaco
                  height="100%"
                  defaultLanguage={langOf(file.path)}
                  theme="vs-dark"
                  value={file.content ?? '// empty'}
                  options={{
                    readOnly: true,
                    minimap: { enabled: false },
                    fontSize: 12.5,
                    fontFamily: 'var(--font-geist-mono)',
                    scrollBeyondLastLine: false,
                    automaticLayout: true,
                  }}
                />
              </div>
            </>
          ) : (
            <EmptyState title="Choose a file" description="Select a file from the list to view its contents." />
          )}
        </Card>
      </div>
    </div>
  );
}