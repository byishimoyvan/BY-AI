'use client';

import * as React from 'react';
import { Badge, Card, StatusDot } from '@/components/ui';

const RISK_MATRIX = [
  { tool: 'filesystem.list / read / write', risk: 'SAFE — reads only; writes require approval' },
  { tool: 'filesystem.write / mkdir / delete', risk: 'APPROVAL_REQUIRED' },
  { tool: 'project.create / delete', risk: 'APPROVAL_REQUIRED' },
  { tool: 'project.inspect / test', risk: 'SAFE' },
  { tool: 'git.commit', risk: 'APPROVAL_REQUIRED' },
  { tool: 'terminal.execute', risk: 'APPROVAL_REQUIRED' },
  { tool: 'network.*', risk: 'APPROVAL_REQUIRED · disabled until TERMINAL_ENABLED / network lab authorized' },
  { tool: 'lab.start / stop', risk: 'APPROVAL_REQUIRED' },
];

export default function SecurityPage() {
  const [settings, setSettings] = React.useState<any>(null);
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    fetch('/api/settings')
      .then((r) => r.json())
      .then((d) => setSettings(d.settings))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-6">
        <h1 className="text-xl font-semibold">Security</h1>
        <p className="text-xs text-muted">Risk policy, path guards and secrets handling</p>
      </div>

      {loading && <div className="text-sm text-muted">Loading…</div>}

      {!loading && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <div className="border-b border-line px-5 py-4">
              <h2 className="text-base font-semibold">Tool risk policy</h2>
              <p className="mt-0.5 text-xs text-muted">Every tool is SAFE, APPROVAL_REQUIRED or BLOCKED</p>
            </div>
            <ul className="divide-y divide-line">
              {RISK_MATRIX.map((r) => {
                const risk = r.risk.startsWith('APPROVAL') ? 'APPROVAL_REQUIRED' : r.risk.startsWith('SAFE') ? 'SAFE' : 'BLOCKED';
                return (
                  <li key={r.tool} className="flex items-start justify-between gap-3 px-5 py-3">
                    <span className="font-mono text-[12px]">{r.tool}</span>
                    <Badge tone={risk === 'SAFE' ? 'ok' : risk === 'APPROVAL_REQUIRED' ? 'warn' : 'danger'}>
                      {r.risk}
                    </Badge>
                  </li>
                );
              })}
            </ul>
          </Card>

          <div className="space-y-4">
            <Card>
              <div className="border-b border-line px-5 py-4">
                <h2 className="text-base font-semibold">Path guard</h2>
                <p className="mt-0.5 text-xs text-muted">WorkspacePolicy · enforced before any file operation</p>
              </div>
              <div className="space-y-2 px-5 py-4 text-xs text-muted">
                <div className="flex items-center gap-2"><StatusDot tone="ok" /> Path traversal blocked (`..` escapes)</div>
                <div className="flex items-center gap-2"><StatusDot tone="ok" /> System dirs blocked (Windows, Program Files, etc.)</div>
                <div className="flex items-center gap-2"><StatusDot tone="ok" /> Sensitive segments blocked (.env, .ssh, keys, tokens)</div>
                <div className="flex items-center gap-2"><StatusDot tone="warn" /> Workspace root: <code>{settings?.workspaceRoot ?? '—'}</code></div>
              </div>
            </Card>

            <Card>
              <div className="border-b border-line px-5 py-4">
                <h2 className="text-base font-semibold">Secrets handling</h2>
                <p className="mt-0.5 text-xs text-muted">SecretRedactor · applied to logs and results</p>
              </div>
              <div className="px-5 py-4 text-xs text-muted">
                API keys, passwords and token patterns are masked before activity logs or approval payloads are stored.
              </div>
            </Card>

            <Card>
              <div className="border-b border-line px-5 py-4">
                <h2 className="text-base font-semibold">Session auth</h2>
                <p className="mt-0.5 text-xs text-muted">Sessions protected by http-only cookie</p>
              </div>
              <div className="flex items-center gap-2 px-5 py-4 text-xs text-muted">
                <StatusDot tone="ok" /> sha256-hashed session tokens, httpOnly cookie, session-scoped user context
              </div>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}