import * as React from 'react';

export function cn(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(' ');
}

export function Button({
  className,
  variant = 'default',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'gold' | 'ghost' | 'danger' | 'outline';
}) {
  const variants = {
    default: 'bg-line text-foreground hover:bg-[#2c2c34]',
    gold: 'bg-primary text-black font-medium hover:bg-primary-dim',
    ghost: 'bg-transparent hover:bg-line text-foreground',
    outline: 'bg-transparent border border-line text-foreground hover:bg-line',
    danger: 'bg-danger/15 text-danger hover:bg-danger/25 border border-danger/30',
  };
  return (
    <button
      className={cn(
        'inline-flex h-9 items-center justify-center gap-2 rounded-md px-4 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:cursor-not-allowed disabled:opacity-50',
        variants[variant],
        className
      )}
      {...props}
    />
  );
}

export function Card({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('rounded-lg border border-line bg-panel', className)}
      {...props}
    />
  );
}

export function CardHeader({ title, description, actions }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
      <div>
        <h2 className="text-base font-semibold">{title}</h2>
        {description && <p className="mt-0.5 text-xs text-muted">{description}</p>}
      </div>
      {actions}
    </div>
  );
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className="h-9 w-full rounded-md border border-line bg-[#0e0e11] px-3 text-sm text-foreground placeholder:text-muted focus:border-primary/60 focus:outline-none focus:ring-2 focus:ring-primary/25"
      {...props}
    />
  );
}

export function Textarea({
  ref,
  className,
  ...props
}: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: React.Ref<HTMLTextAreaElement> }) {
  return (
    <textarea
      ref={ref}
      className={`w-full rounded-md border border-line bg-[#0e0e11] px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-primary/60 focus:outline-none focus:ring-2 focus:ring-primary/25 ${className ?? ''}`}
      {...props}
    />
  );
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className="h-9 w-full rounded-md border border-line bg-[#0e0e11] px-3 text-sm text-foreground focus:border-primary/60 focus:outline-none focus:ring-2 focus:ring-primary/25"
      {...props}
    />
  );
}

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

export function StatusDot({ tone = 'ok', pulse = false }: { tone?: 'ok' | 'warn' | 'danger' | 'muted' | 'gold'; pulse?: boolean }) {
  const tones = {
    ok: 'bg-ok',
    warn: 'bg-primary',
    danger: 'bg-danger',
    muted: 'bg-muted',
    gold: 'bg-primary',
  };
  return <span className={cn('inline-block h-2 w-2 shrink-0 rounded-full', tones[tone], pulse && 'pulse-dot')} />;
}

export function Badge({
  children,
  tone = 'muted',
  className,
}: {
  children: React.ReactNode;
  tone?: 'muted' | 'gold' | 'ok' | 'danger' | 'warn';
  className?: string;
}) {
  const tones = {
    muted: 'border-line bg-line/40 text-muted',
    gold: 'border-primary/40 bg-primary/10 text-primary',
    ok: 'border-ok/30 bg-ok/10 text-ok',
    danger: 'border-danger/30 bg-danger/10 text-danger',
    warn: 'border-primary/40 bg-primary/10 text-primary',
  };
  return (
    <span className={cn('inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium uppercase tracking-wide', tones[tone], className)}>
      {children}
    </span>
  );
}

export function EmptyState({ title, description, action }: { title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-line px-6 py-14 text-center">
      <div className="text-sm font-semibold">{title}</div>
      {description && <p className="mt-1 max-w-sm text-xs text-muted">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function RiskBadge({ risk }: { risk: string }) {
  const tone = risk === 'SAFE' ? 'ok' : risk === 'APPROVAL_REQUIRED' ? 'warn' : 'danger';
  return <Badge tone={tone}>{risk.toLowerCase()}</Badge>;
}