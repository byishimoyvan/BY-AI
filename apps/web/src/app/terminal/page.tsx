'use client';

import * as React from 'react';
import { Badge, Card, StatusDot } from '@/components/ui';

interface Settings {
  terminalEnabled: boolean;
  demoMode: boolean;
  maxIterations: number;
}

export default function TerminalPage() {
  const [settings, setSettings] = React.useState<Settings | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [cmd, setCmd] = React.useState('');
  const [lines, setLines] = React.useState<string[]>([]);
  const [running, setRunning] = React.useState(false);

  React.useEffect(() => {
    fetch('/api/settings')
      .then((r) => r.json())
      .then((d) => setSettings(d.settings))
      .finally(() => setLoading(false));
  }, []);

  const run = async () => {
    if (!cmd.trim() || running) return;
    const text = cmd.trim();
    setCmd('');
    setLines((prev) => [...prev, `$ ${text}`]);
    setRunning(true);
    try {
      const res = await fetch('/api/tools/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool: 'terminal.execute', input: { command: text } }),
      });
      const data = await res.json();
      if (!data.success) {
        setLines((prev) => [...prev, `! ${data.error?.message ?? 'command rejected'}`]);
      } else if (data.result?.mode === 'DEMO') {
        setLines((prev) => [...prev, `[demo] simulated output: ${data.result?.result ?? ''}`]);
      } else {
        setLines((prev) => [...prev, String(data.result?.result ?? '(no output)')]);
      }
    } catch (e) {
      setLines((prev) => [...prev, `! ${e instanceof Error ? e.message : String(e)}`]);
    } finally {
      setRunning(false);
    }
  };

  if (loading) return <div className="text-sm text-muted">Loading terminal…</div>;

  const enabled = settings?.terminalEnabled ?? false;

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Terminal</h1>
          <p className="text-xs text-muted">Local command execution policy</p>
        </div>
        <Badge tone={enabled ? 'ok' : 'warn'}>{enabled ? 'enabled' : 'disabled'}</Badge>
      </div>

      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <Card>
          <div className="px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">Policy</div>
            <div className="mt-1 text-sm">30s timeout · 100KB output cap</div>
          </div>
        </Card>
        <Card>
          <div className="px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">Cwd</div>
            <div className="mt-1 truncate font-mono text-[11px]">workspace/** only</div>
          </div>
        </Card>
        <Card>
          <div className="px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">Risk</div>
            <div className="mt-1 flex items-center gap-1.5 text-sm">
              <StatusDot tone="warn" /> approval required
            </div>
          </div>
        </Card>
      </div>

      {!enabled && (
        <div className="rounded-md border border-primary/30 bg-primary/5 px-4 py-3 text-xs text-muted">
          <span className="font-semibold text-primary">LOCAL TERMINAL NOT ENABLED</span> — the terminal capability is intentionally
          off. Enable <code>TERMINAL_ENABLED=true</code> in <code>apps/web/.env.local</code> only when you want BY AI to run local
          commands. Every command still goes through the approval pipeline.
        </div>
      )}

      <Card className="mt-4 overflow-hidden">
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <StatusDot tone={enabled ? 'ok' : 'muted'} pulse={enabled} />
          <span className="font-mono text-[11px] text-muted">by-ai-lab :: workspace</span>
        </div>
        <div className="h-[45vh] overflow-y-auto bg-[#070709] p-3 font-mono text-[12.5px] leading-relaxed">
          {lines.length === 0 && (
            <div className="text-muted">
              {enabled
                ? 'Terminal ready. Commands that need approval will surface in /approvals.'
                : 'Terminal is disabled. Ask BY AI in chat and approve high-risk steps there.'}
            </div>
          )}
          {lines.map((l, i) => (
            <div key={i} className="whitespace-pre-wrap">{l}</div>
          ))}
        </div>
        {enabled && (
          <div className="flex items-center gap-2 border-t border-line bg-[#0e0e11] px-3 py-2">
            <span className="text-primary">$</span>
            <input
              value={cmd}
              onChange={(e) => setCmd(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && run()}
              placeholder="npm test"
              className="w-full bg-transparent font-mono text-[12.5px] outline-none placeholder:text-muted"
            />
          </div>
        )}
      </Card>
    </div>
  );
}