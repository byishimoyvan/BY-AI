'use client';

import * as React from 'react';
import { Badge, Card, EmptyState, StatusDot } from '@/components/ui';

interface Lab {
  id: string;
  name: string;
  description?: string | null;
  image: string | null;
  status: string;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
}

export default function LabsPage() {
  const [labs, setLabs] = React.useState<Lab[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let mounted = true;
    fetch('/api/labs')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Failed to load labs'))))
      .then((data) => mounted && setLabs(data.labs ?? []))
      .catch((e) => mounted && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => mounted && setLoading(false));
    return () => {
      mounted = false;
    };
  }, []);

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-6">
        <h1 className="text-xl font-semibold">Labs</h1>
        <p className="text-xs text-muted">Portable, ephemeral execution environments you can bring up for a task</p>
      </div>

      <div className="mb-6 rounded-md border border-primary/30 bg-primary/5 px-4 py-3 text-xs text-muted">
        Lab environments run through Docker. This machine does not currently have a Docker daemon available, so labs are kept in
        a disabled state — the sandbox executor is wired up and ready to use once Docker is present.
      </div>

      {error && <div className="mb-4 rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">{error}</div>}
      {loading && <div className="text-sm text-muted">Loading…</div>}

      {!loading && labs.length === 0 && (
        <EmptyState
          title="No labs configured"
          description="Labs are ephemeral sandboxes for running analysis and experiments safely."
        />
      )}

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {labs.map((l) => (
          <Card key={l.id}>
            <div className="p-4">
              <div className="flex items-center justify-between">
                <div className="text-sm font-semibold">{l.name}</div>
                <span className="flex items-center gap-1.5 text-[11px] text-muted">
                  <StatusDot tone={l.status === 'running' ? 'ok' : 'muted'} pulse={l.status === 'running'} />
                  {l.status}
                </span>
              </div>
              {l.description && <p className="mt-1.5 text-xs text-muted">{l.description}</p>}
              {l.image && <div className="mt-2 font-mono text-[11px] text-muted">{l.image}</div>}
              <div className="mt-3 flex items-center justify-between border-t border-line pt-2">
                <span className="text-[11px] text-muted">{new Date(l.createdAt).toLocaleDateString()}</span>
                <Badge tone="muted">requires docker</Badge>
              </div>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}