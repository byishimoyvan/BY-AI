'use client';

import * as React from 'react';
import { Badge, Card, EmptyState, RiskBadge } from '@/components/ui';

interface Activity {
  id: string;
  action: string;
  tool: string | null;
  status: string;
  approved: boolean;
  duration?: number | null;
  args: unknown;
  createdAt: string;
}

export default function ActivityPage() {
  const [activities, setActivities] = React.useState<Activity[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let mounted = true;
    fetch('/api/activity?limit=100')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Failed to load activity'))))
      .then((data) => mounted && setActivities(data.activities ?? []))
      .catch((e) => mounted && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => mounted && setLoading(false));
    return () => {
      mounted = false;
    };
  }, []);

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-6">
        <h1 className="text-xl font-semibold">Activity</h1>
        <p className="text-xs text-muted">Every agent action, tool call and approval decision, securely logged.</p>
      </div>

      {error && <div className="mb-4 rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">{error}</div>}
      {loading && <div className="text-sm text-muted">Loading…</div>}

      {!loading && activities.length === 0 && (
        <EmptyState title="No activity logged yet" description="Run an agent task in chat and its actions will be recorded here." />
      )}

      <div className="space-y-2.5">
        {activities.map((a) => (
          <Card key={a.id}>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <div className="min-w-0">
                <div className="text-sm">{a.action}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
                  {a.tool && (
                    <>
                      <span className="font-mono text-primary">{a.tool}</span>
                      <RiskBadge risk={a.approved === false ? 'APPROVAL_REQUIRED' : 'SAFE'} />
                      <span>· approved: {a.approved ? 'yes' : 'no'}</span>
                    </>
                  )}
                </div>
                {Object.keys((a.args ?? {}) as Record<string, unknown>).length > 0 && (
                  <pre className="mt-1.5 max-h-24 overflow-auto rounded bg-[#0e0e11] p-1.5 font-mono text-[10px] text-muted">
                    {JSON.stringify(a.args, null, 2)}
                  </pre>
                )}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <Badge tone={a.status === 'success' ? 'ok' : a.status === 'blocked' ? 'danger' : a.status === 'error' ? 'danger' : 'muted'}>
                  {a.status}
                </Badge>
                <span className="text-[11px] text-muted">
                  {new Date(a.createdAt).toLocaleString()}
                  {a.duration != null ? ` · ${a.duration}ms` : ''}
                </span>
              </div>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}