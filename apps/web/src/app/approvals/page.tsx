'use client';

import * as React from 'react';
import { Badge, Button, Card, EmptyState, RiskBadge } from '@/components/ui';

interface Approval {
  id: string;
  toolId: string;
  risk: string;
  reason: string;
  status: string;
  input: unknown;
  createdAt: string;
  expiresAt: string | null;
}

const STATUS_TONE: Record<string, 'muted' | 'warn' | 'ok' | 'danger'> = {
  pending: 'warn',
  approved: 'ok',
  rejected: 'danger',
  expired: 'muted',
  cancelled: 'muted',
};

export default function ApprovalsPage() {
  const [approvals, setApprovals] = React.useState<Approval[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    try {
      const res = await fetch('/api/approvals');
      if (!res.ok) throw new Error('Failed to load approval requests');
      const data = await res.json();
      setApprovals(data.approvals ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    load();
    const timer = window.setInterval(load, 4000);
    return () => window.clearInterval(timer);
  }, [load]);

  const decide = async (id: string, action: 'approve' | 'reject') => {
    const res = await fetch(`/api/approvals/${id}/${action}`, { method: 'POST' });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      setError(data?.error?.message ?? `Could not ${action}.`);
    }
    load();
  };

  const pending = approvals.filter((a) => a.status === 'pending').length;

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-6">
        <h1 className="text-xl font-semibold">Approvals</h1>
        <p className="text-xs text-muted">
          Pending requests: <span className="font-semibold text-primary">{pending}</span>
        </p>
      </div>

      {error && <div className="mb-4 rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">{error}</div>}

      {loading ? (
        <div className="text-sm text-muted">Loading…</div>
      ) : approvals.length === 0 ? (
        <EmptyState title="No approval requests" description="High-risk tool calls from the agent will appear here for your review." />
      ) : (
        <div className="space-y-3">
          {approvals.map((a) => (
            <Card key={a.id}>
              <div className="flex flex-wrap items-start justify-between gap-3 p-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold">{a.toolId}</span>
                    <RiskBadge risk={a.risk} />
                    <Badge tone={STATUS_TONE[a.status] ?? 'muted'}>{a.status}</Badge>
                  </div>
                  <div className="mt-1 text-xs text-muted">{a.reason || 'Executed on behalf of BY AI'}</div>
                  {Object.keys(a.input as Record<string, unknown>).length > 0 && (
                    <pre className="mt-2 max-h-40 overflow-auto rounded bg-[#0e0e11] p-2 font-mono text-[11px] text-muted">
                      {JSON.stringify(a.input, null, 2)}
                    </pre>
                  )}
                  <div className="mt-2 text-[11px] text-muted">
                    requested {new Date(a.createdAt).toLocaleString()}
                    {a.expiresAt && <> · expires {new Date(a.expiresAt).toLocaleString()}</>}
                  </div>
                </div>

                {a.status === 'pending' && (
                  <div className="flex shrink-0 gap-2">
                    <Button variant="gold" onClick={() => decide(a.id, 'approve')}>Approve</Button>
                    <Button variant="danger" onClick={() => decide(a.id, 'reject')}>Reject</Button>
                  </div>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}