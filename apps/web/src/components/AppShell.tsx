'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import * as React from 'react';
import { cn } from './ui';
import { CommandPalette } from './CommandPalette';

const NAV = [
  { name: 'Dashboard', href: '/dashboard' },
  { name: 'Chat', href: '/chat' },
  { name: 'Projects', href: '/projects' },
  { name: 'Knowledge', href: '/knowledge' },
  { name: 'Terminal', href: '/terminal' },
  { name: 'Network Lab', href: '/network' },
  { name: 'Labs', href: '/labs' },
  { name: 'Tools', href: '/tools' },
  { name: 'Approvals', href: '/approvals' },
  { name: 'Activity', href: '/activity' },
  { name: 'Security', href: '/security' },
  { name: 'Settings', href: '/settings' },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [collapsed, setCollapsed] = React.useState(false);
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  const [agent, setAgent] = React.useState<{ status: string; demo: boolean; model?: string }>({
    status: 'READY',
    demo: false,
  });

  const isAuthPage = pathname === '/login' || pathname === '/signup';

  React.useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
      if (e.key === 'Escape') {
        setPaletteOpen(false);
        setMobileOpen(false);
      }
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, []);

  React.useEffect(() => {
    let mounted = true;
    fetch('/api/settings')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!mounted || !data) return;
        setAgent({
          status: 'READY',
          demo: data.settings?.demoMode ?? false,
          model: data.settings?.model?.model,
        });
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  const logout = async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    router.push('/login');
    router.refresh();
  };

  if (isAuthPage) {
    return <>{children}</>;
  }

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      {/* Sidebar */}
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-40 flex flex-col border-r border-line bg-[#0d0d10] transition-all duration-200',
          collapsed ? 'w-16' : 'w-60',
          mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        )}
      >
        <div className="flex h-14 items-center gap-2.5 border-b border-line px-4">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-primary/40 bg-primary/10">
            <span className="text-[11px] font-bold text-primary">AI</span>
          </div>
          {!collapsed && <span className="text-sm font-bold tracking-wide">BY AI LAB</span>}
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-3">
          {NAV.map((item) => {
            const active = pathname === item.href || pathname.startsWith(item.href + '/');
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMobileOpen(false)}
                className={cn(
                  'flex items-center gap-2.5 rounded-md px-3 py-1.5 text-[13px] transition-colors',
                  active
                    ? 'bg-primary/10 text-primary'
                    : 'text-muted hover:bg-line/50 hover:text-foreground'
                )}
                title={item.name}
              >
                <span className={cn('h-1.5 w-1.5 rounded-full', active ? 'bg-primary' : 'bg-muted/60')} />
                {!collapsed && <span>{item.name}</span>}
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-line p-3">
          <div className="flex items-center gap-2">
            <span className={cn('h-2 w-2 rounded-full', agent.demo ? 'bg-primary pulse-dot' : 'bg-ok')} />
            <div className="min-w-0">
              <div className="text-xs font-medium">Agent {agent.demo ? 'DEMO' : 'READY'}</div>
              {!collapsed && <div className="truncate text-[11px] text-muted">{agent.model ?? 'no model configured'}</div>}
            </div>
          </div>
        </div>
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-30 bg-black/60 lg:hidden" onClick={() => setMobileOpen(false)} />
      )}

      {/* Main */}
      <div className={cn('flex min-w-0 flex-1 flex-col transition-all duration-200 lg:ml-0', collapsed ? 'lg:ml-16' : 'lg:ml-60')}>
        {/* Top bar */}
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-line bg-[#0d0d10]/80 px-4 backdrop-blur">
          <div className="flex items-center gap-3">
            <button
              className="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-line lg:hidden"
              onClick={() => setMobileOpen(true)}
              aria-label="Open sidebar"
            >
              <MenuIcon />
            </button>
            <button
              className="hidden h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-line lg:flex"
              onClick={() => setCollapsed((v) => !v)}
              aria-label="Toggle sidebar"
            >
              <CollapseIcon />
            </button>
            <span className="text-xs text-muted">Ctrl K · command palette</span>
          </div>

          <div className="flex items-center gap-3">
            {agent.demo && (
              <span className="rounded border border-primary/40 bg-primary/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-primary">
                Demo Mode
              </span>
            )}
            <button
              onClick={logout}
              className="rounded-md px-2 py-1 text-xs text-muted hover:bg-line hover:text-foreground"
            >
              Sign out
            </button>
          </div>
        </header>

        <main className="min-w-0 flex-1 overflow-y-auto">
          <div className="animate-fade-in p-6 lg:p-8">{children}</div>
        </main>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}

function MenuIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M2 4h12M2 8h12M2 12h12" strokeLinecap="round" />
    </svg>
  );
}

function CollapseIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M10 3l-5 5 5 5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}