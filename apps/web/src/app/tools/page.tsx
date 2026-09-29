'use client';

import * as React from 'react';
import { Badge, Card, StatusDot } from '@/components/ui';

interface Tool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  enabled?: boolean;
  policy?: 'SAFE' | 'APPROVAL_REQUIRED' | 'BLOCKED';
}

export default function ToolsPage() {
  const [tools, setTools] = React.useState<Tool[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    fetch('/api/tools')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Failed to load tools'))))
      .then((data) => setTools(data.tools ?? []))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-6">
        <h1 className="text-xl font-semibold">Tools</h1>
        <p className="text-xs text-muted">The registry of capabilities BY AI can invoke. High-risk tools require approval.</p>
      </div>

      {error && <div className="mb-4 rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">{error}</div>}
      {loading && <div className="text-sm text-muted">Loading registry…</div>}

      <div className="grid gap-4 md:grid-cols-2">
        {tools.map((t) => (
          <Card key={t.name}>
            <div className="p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold">{t.name}</span>
                  <Badge tone={t.enabled === false ? 'danger' : 'ok'}>{t.enabled === false ? 'disabled' : 'enabled'}</Badge>
                </div>
                <span className="flex items-center gap-1.5 text-[11px] text-muted">
                  <StatusDot tone={t.policy === 'SAFE' ? 'ok' : t.policy === 'APPROVAL_REQUIRED' ? 'warn' : 'danger'} />
                  {t.policy ?? 'SAFE'}
                </span>
              </div>
              {t.description && <p className="mt-1.5 text-xs text-muted">{t.description}</p>}
              <pre className="mt-3 max-h-40 overflow-auto rounded bg-[#0e0e11] p-2 font-mono text-[10px] leading-relaxed text-muted">
                {JSON.stringify(t.inputSchema ?? {}, null, 2)}
              </pre>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}