'use client';

import * as React from 'react';
import { Badge, Card, StatusDot } from '@/components/ui';

interface SettingsData {
  database: 'connected' | 'unavailable';
  demoMode: boolean;
  terminalEnabled: boolean;
  networkEnabled: boolean;
  maxIterations: number;
  model: { model: string; baseURL: string; configured: boolean; provider?: string };
  workspaceRoot: string;
  global: Record<string, string>;
}

export default function SettingsPage() {
  const [settings, setSettings] = React.useState<SettingsData | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    fetch('/api/settings')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Failed to load settings'))))
      .then((d) => setSettings(d.settings))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, []);

  const rows: Array<[string, React.ReactNode]> = settings
    ? [
        ['Database', <StatusWithText key="db" ok={settings.database === 'connected'} on={settings.database} />],
        ['Provider', settings.model.provider ?? 'openai-compatible'],
        ['Model', settings.model.model],
        ['Base URL', settings.model.baseURL],
        ['Configured', settings.model.configured ? 'yes (real inference)' : 'no — running in demo mode'],
        ['Demo mode', settings.demoMode ? 'enabled' : 'disabled'],
        ['Terminal', settings.terminalEnabled ? 'enabled' : 'disabled'],
        ['Network tools', settings.networkEnabled ? 'enabled' : 'disabled'],
        ['Max iterations', String(settings.maxIterations)],
        ['Workspace root', <code key="ws" className="font-mono text-[11px]">{settings.workspaceRoot}</code>],
      ]
    : [];

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <h1 className="text-xl font-semibold">Settings</h1>
        <p className="text-xs text-muted">Runtime configuration · read from <code>apps/web/.env.local</code> and DB</p>
      </div>

      {error && <div className="mb-4 rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">{error}</div>}
      {loading && <div className="text-sm text-muted">Loading…</div>}

      {settings && (
        <>
          <Card>
            <div className="border-b border-line px-5 py-4">
              <h2 className="flex items-center gap-2 text-base font-semibold">
                <StatusDot tone="ok" /> Runtime
              </h2>
            </div>
            <dl className="divide-y divide-line">
              {rows.map(([label, value]) => (
                <div key={label} className="flex items-center justify-between gap-4 px-5 py-3">
                  <dt className="shrink-0 text-sm text-muted">{label}</dt>
                  <dd className="min-w-0 truncate text-right text-sm">{value}</dd>
                </div>
              ))}
            </dl>
          </Card>

          <div className="mt-4 flex flex-wrap gap-2">
            <Badge tone={settings.demoMode ? 'warn' : 'ok'}>{settings.demoMode ? 'DEMO' : 'LIVE'}</Badge>
            <Badge tone="muted">embedding: Float[] (pgvector later)</Badge>
            <Badge tone="muted">cookies: httpOnly</Badge>
          </div>
        </>
      )}
    </div>
  );
}

function StatusWithText({ ok, on }: { ok: boolean; on: string }) {
  return (
    <span className="flex items-center gap-2">
      <StatusDot tone={ok ? 'ok' : 'danger'} />
      {on}
    </span>
  );
}