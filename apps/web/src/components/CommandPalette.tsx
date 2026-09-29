'use client';

import { useRouter } from 'next/navigation';
import * as React from 'react';

interface Command {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [query, setQuery] = React.useState('');
  const inputRef = React.useRef<HTMLInputElement>(null);

  const commands: Command[] = [
    { id: 'new-project', label: 'New Project', hint: '/projects', run: () => router.push('/projects?new=1') },
    { id: 'open-project', label: 'Open Project', hint: '/projects', run: () => router.push('/projects') },
    { id: 'ask-ai', label: 'Ask BY AI', hint: '/chat', run: () => router.push('/chat') },
    { id: 'open-terminal', label: 'Open Terminal', hint: '/terminal', run: () => router.push('/terminal') },
    { id: 'knowledge', label: 'Knowledge', hint: '/knowledge', run: () => router.push('/knowledge') },
    { id: 'network', label: 'Network Lab', hint: '/network', run: () => router.push('/network') },
    { id: 'labs', label: 'Labs', hint: '/labs', run: () => router.push('/labs') },
    { id: 'approvals', label: 'Approvals', hint: '/approvals', run: () => router.push('/approvals') },
    { id: 'activity', label: 'Activity', hint: '/activity', run: () => router.push('/activity') },
    { id: 'settings', label: 'Settings', hint: '/settings', run: () => router.push('/settings') },
  ];

  React.useEffect(() => {
    if (open) {
      setQuery('');
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  if (!open) return null;

  const filtered = commands.filter((c) => c.label.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-4 pt-[15vh]" onClick={onClose}>
      <div
        className="w-full max-w-lg overflow-hidden rounded-lg border border-line bg-[#131318] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-line px-4">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="shrink-0 text-muted">
            <circle cx="7" cy="7" r="5" />
            <path d="M11 11l3.5 3.5" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type a command…"
            className="h-12 w-full bg-transparent text-sm outline-none placeholder:text-muted"
          />
          <span className="shrink-0 text-[11px] text-muted">ESC</span>
        </div>
        <div className="max-h-72 overflow-y-auto p-1.5">
          {filtered.length === 0 && <div className="px-3 py-4 text-xs text-muted">No matching commands.</div>}
          {filtered.map((c) => (
            <button
              key={c.id}
              onClick={() => {
                onClose();
                c.run();
              }}
              className="flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-sm text-foreground hover:bg-line/60"
            >
              <span>{c.label}</span>
              {c.hint && <span className="font-mono text-[11px] text-muted">{c.hint}</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}