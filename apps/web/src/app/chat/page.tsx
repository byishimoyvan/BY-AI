'use client';

import * as React from 'react';
import { Badge, Button, Card, cn, RiskBadge, StatusDot, Textarea } from '@/components/ui';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'approval' | 'system';
  content: string;
  tool?: string;
  state?: string;
  result?: unknown;
  mode?: string;
  approval?: {
    id: string;
    tool: string;
    reason: string;
    risk: string;
    input: unknown;
  } | null;
}

interface TraceEntry {
  type: string;
  [key: string]: unknown;
}

interface PlanStep {
  description: string;
  tool: string | null;
}

export default function ChatPage() {
  const [messages, setMessages] = React.useState<ChatMessage[]>([]);
  const [input, setInput] = React.useState('');
  const [running, setRunning] = React.useState(false);
  const [sessionId, setSessionId] = React.useState<string | undefined>();
  const [status, setStatus] = React.useState<'idle' | 'thinking' | 'waiting' | 'running' | 'done'>('idle');
  const [trace, setTrace] = React.useState<TraceEntry[]>([]);
  const [showTrace, setShowTrace] = React.useState(false);
  const [agentStatus, setAgentStatus] = React.useState<'READY' | 'THINKING' | 'PLANNING' | 'EXECUTING' | 'WAITING_FOR_APPROVAL' | 'COMPLETED' | 'ERROR'>('READY');
  const inputRef = React.useRef<HTMLTextAreaElement>(null);

  const globalId = React.useRef(0);
  const nextId = () => `m_${++globalId.current}`;
  const didApprove = React.useRef(new Set<string>());

  const patchMessage = (id: string, patch: Partial<ChatMessage>) => {
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  };

  const send = async () => {
    if (!input.trim() || running) return;
    const text = input.trim();
    setInput('');
    setRunning(true);
    setStatus('thinking');
    setAgentStatus('THINKING');

    const userMsg: ChatMessage = { id: nextId(), role: 'user', content: text };
    setMessages((prev) => [...prev, userMsg]);

    let currentToolId: string | null = null;
    let assistantId: string | null = null;

    const evLog: TraceEntry[] = [{ type: 'request', text }];

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, sessionId }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        pushError(data?.error?.message ?? 'Chat request failed.');
        return;
      }

      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      const handleEvent = async (raw: string) => {
        if (!raw.startsWith('event: ')) return;
        const nl = raw.indexOf('\n');
        const event = raw.slice(7, nl).trim();
        const dataRaw = raw.slice(nl + 1).replace(/^data: /, '');
        let data: any = {};
        try {
          data = JSON.parse(dataRaw);
        } catch {
          data = {};
        }
        evLog.push({ type: event, ...data });

        switch (event) {
          case 'agent.thinking':
            setAgentStatus('THINKING');
            break;
          case 'agent.plan_created': {
            const plan = data.plan as { steps: PlanStep[] };
            const content = (plan?.steps ?? [])
              .map((s, i) => `${i + 1}. ${s.description}${s.tool ? ` \`${s.tool}\`` : ''}`)
              .join('\n');
            pushAssistant(`I will:\n${content}`);
            setAgentStatus('PLANNING');
            break;
          }
          case 'tool.selected':
            setAgentStatus('EXECUTING');
            break;
          case 'tool.started': {
            const id = nextId();
            currentToolId = id;
            setMessages((prev) => [
              ...prev,
              { id, role: 'tool', tool: String(data.tool ?? ''), content: '', state: 'running' },
            ]);
            break;
          }
          case 'tool.completed': {
            if (currentToolId) {
              patchMessage(currentToolId, {
                state: 'done',
                content: '',
                result: data.result,
                mode: data.mode,
              });
            }
            setAgentStatus('EXECUTING');
            break;
          }
          case 'tool.failed': {
            if (currentToolId) {
              patchMessage(currentToolId, {
                state: 'error',
                content: String(data.error ?? 'tool failed'),
              });
            }
            break;
          }
          case 'approval.required': {
            const id = nextId();
            didApprove.current.add(String(data.approvalId));
            setMessages((prev) => [
              ...prev,
              {
                id,
                role: 'approval',
                content: '',
                approval: {
                  id: String(data.approvalId),
                  tool: String(data.tool),
                  reason: String(data.reason),
                  risk: String(data.risk),
                  input: data.input,
                },
              },
            ]);
            setStatus('waiting');
            setAgentStatus('WAITING_FOR_APPROVAL');
            break;
          }
          case 'approval.approved': {
            setMessages((prev) =>
              prev.map((m) =>
                m.role === 'approval' && m.approval?.id === String(data.approvalId)
                  ? { ...m, content: 'Approved', state: 'approved' }
                  : m
              )
            );
            setStatus('thinking');
            setAgentStatus('EXECUTING');
            break;
          }
          case 'approval.rejected': {
            setMessages((prev) =>
              prev.map((m) =>
                m.role === 'approval' && m.approval?.id === String(data.approvalId)
                  ? { ...m, content: 'Rejected', state: 'rejected' }
                  : m
              )
            );
            break;
          }
          case 'agent.completed': {
            if (assistantId) {
              patchMessage(assistantId, { content: String(data.response ?? '') });
            } else {
              pushAssistant(String(data.response ?? 'Done.'));
            }
            setSessionId((data as any).sessionId ?? undefined);
            setAgentStatus('COMPLETED');
            setStatus('done');
            break;
          }
          case 'agent.failed': {
            pushError(String(data.error ?? 'Agent failed.'));
            setAgentStatus('ERROR');
            break;
          }
          case 'error': {
            pushError(String(data.message ?? 'Unknown error'));
            setAgentStatus('ERROR');
            break;
          }
        }
      };

      while (true) {
        const { done, value } = await reader!.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() ?? '';
        for (const chunk of chunks) {
          await handleEvent(chunk.replace(/\n{2,}$/, ''));
        }
      }
      if (buffer.trim()) await handleEvent(buffer.trim());

      setTrace(evLog);
      setRunning(false);
      if (status !== 'done') setStatus('done');
      inputRef.current?.focus();
    } catch (err) {
      pushError(err instanceof Error ? err.message : String(err));
      setRunning(false);
      setAgentStatus('ERROR');
    }
  };

  function pushAssistant(content: string) {
    const id = nextId();
    setMessages((prev) => [...prev, { id, role: 'assistant', content }]);
    return id;
  }

  function pushError(content: string) {
    const id = nextId();
    setMessages((prev) => [...prev, { id, role: 'system', content, state: 'error' }]);
  }

  const decide = async (approvalId: string, action: 'approve' | 'reject') => {
    const res = await fetch(`/api/approvals/${approvalId}/${action}`, { method: 'POST' });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      pushError(data?.error?.message ?? `Could not ${action}.`);
    }
  };

  return (
    <div className="mx-auto flex h-[calc(100vh-8rem)] max-w-5xl flex-col">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Chat</h1>
          <p className="text-xs text-muted">Streaming agent conversation · approvals handled inline</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5 text-xs text-muted">
            <StatusDot tone={agentStatus === 'READY' || agentStatus === 'COMPLETED' ? 'ok' : agentStatus === 'WAITING_FOR_APPROVAL' ? 'warn' : agentStatus === 'ERROR' ? 'danger' : 'gold'} pulse={running} />
            Agent · {agentStatus}
          </span>
          <Button variant="outline" onClick={() => setShowTrace((v) => !v)}>View Trace</Button>
        </div>
      </div>

      {/* Trace */}
      {showTrace && (
        <Card className="mb-4 overflow-auto">
          <div className="px-5 py-3 font-mono text-[11px] text-muted">
            {trace.length === 0 && <div>No trace for this session yet.</div>}
            {trace.map((t, i) => (
              <div key={i} className="py-0.5">
                <span className="text-primary">{t.type}</span> {JSON.stringify(t)}
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Messages */}
      <div className="flex-1 space-y-3 overflow-y-auto rounded-lg border border-line bg-[#0d0d10] p-4">
        {messages.length === 0 && (
          <div className="py-16 text-center">
            <div className="text-sm text-muted">Ask BY AI anything about your workspace.</div>
            <div className="mt-2 text-xs text-muted">
              Example: “Create a Node.js HTTP server called hello-agent inside my workspace”
            </div>
          </div>
        )}
        {messages.map((m) => (
          <MessageView key={m.id} m={m} onDecide={decide} />
        ))}
      </div>

      {/* Input */}
      <div className="mt-3 rounded-lg border border-line bg-[#0d0d10] p-2">
        <Textarea
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              send();
            }
          }}
          placeholder="Message BY AI… (Ctrl+Enter to send)"
          rows={2}
          className="border-0 bg-transparent focus:ring-0"
        />
        <div className="flex items-center justify-between px-1 pt-1">
          <span className="text-[11px] text-muted">Ctrl + Enter to send</span>
          <Button variant="gold" onClick={send} disabled={running || !input.trim()}>
            {running ? 'Running…' : 'Send'}
          </Button>
        </div>
      </div>
    </div>
  );
}

function MessageView({
  m,
  onDecide,
}: {
  m: ChatMessage;
  onDecide: (id: string, action: 'approve' | 'reject') => void;
}) {
  if (m.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[80%] rounded-lg bg-line/60 px-3.5 py-2 text-sm">{m.content}</div>
      </div>
    );
  }

  if (m.role === 'assistant') {
    return (
      <div className="max-w-[85%] text-sm leading-relaxed">
        <div className="mb-0.5 text-[11px] font-semibold uppercase tracking-wide text-primary">BY AI</div>
        <div className="whitespace-pre-wrap">{m.content}</div>
      </div>
    );
  }

  if (m.role === 'tool') {
    const running = m.state === 'running';
    return (
      <div className="rounded-md border border-line bg-[#101015]">
        <div className="flex items-center justify-between border-b border-line px-3 py-1.5">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] text-foreground">{m.tool}</span>
            {m.mode === 'DEMO' && <Badge tone="warn">DEMO</Badge>}
          </div>
          {running && <span className="text-[11px] text-primary pulse-dot">RUNNING…</span>}
          {m.state === 'error' && <Badge tone="danger">failed</Badge>}
          {m.state === 'done' && <Badge tone="ok">completed</Badge>}
        </div>
        {m.state === 'done' && m.result != null && (
          <pre className="max-h-48 overflow-auto px-3 py-2 font-mono text-[11px] text-muted">
            {typeof m.result === 'string' ? m.result : JSON.stringify(m.result, null, 2)}
          </pre>
        )}
        {m.content && <div className="px-3 py-2 font-mono text-[11px] text-danger">{m.content}</div>}
      </div>
    );
  }

  if (m.role === 'approval' && m.approval) {
    const a = m.approval;
    const decided = m.state === 'approved' || m.state === 'rejected';
    return (
      <div className={cn('rounded-lg border px-4 py-3', decided ? 'border-line' : 'border-primary/40 bg-primary/5')}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold">Action request</span>
            <RiskBadge risk={a.risk} />
          </div>
          {decided && <Badge tone={m.state === 'approved' ? 'ok' : 'danger'}>{m.state}</Badge>}
        </div>
        {!decided && (
          <>
            <div className="mt-2 text-sm">
              BY AI wants to run <span className="font-mono text-primary">{a.tool}</span>
            </div>
            <div className="mt-1 text-xs text-muted">{a.reason}</div>
            {a.input && Object.keys(a.input).length > 0 && (
              <pre className="mt-2 max-h-32 overflow-auto rounded bg-[#0e0e11] p-2 font-mono text-[11px] text-muted">
                {JSON.stringify(a.input, null, 2)}
              </pre>
            )}
            <div className="mt-3 flex gap-2">
              <Button variant="gold" onClick={() => onDecide(a.id, 'approve')}>Approve</Button>
              <Button variant="danger" onClick={() => onDecide(a.id, 'reject')}>Reject</Button>
            </div>
          </>
        )}
      </div>
    );
  }

  // system/error
  return (
    <div className="rounded-md border border-danger/30 bg-danger/5 px-3.5 py-2 text-sm text-danger">{m.content || m.state}</div>
  );
}