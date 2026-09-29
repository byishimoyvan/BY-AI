'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import * as React from 'react';
import { Button, Field, Input } from '@/components/ui';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error?.message ?? 'Login failed');
      router.push('/dashboard');
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded border border-primary/40 bg-primary/10">
            <span className="text-xs font-bold text-primary">AI</span>
          </div>
          <span className="text-lg font-bold tracking-wide">BY AI LAB</span>
        </div>
        <p className="mb-6 text-center text-xs uppercase tracking-widest text-muted">Sign in to your account</p>

        <div className="rounded-lg border border-line bg-panel p-6">
          <form onSubmit={submit} className="space-y-4">
            <Field label="Email">
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@by-ai-lab.local" autoFocus autoComplete="email" />
            </Field>
            <Field label="Password">
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" autoComplete="current-password" />
            </Field>
            {error && <div className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-xs text-danger">{error}</div>}
            <Button variant="gold" type="submit" disabled={busy || !email || !password} className="w-full">
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>
        </div>

        <p className="mt-4 text-center text-xs text-muted">
          No account? <Link href="/signup" className="text-primary hover:underline">Create one</Link>
        </p>

        <div className="mt-6 rounded-md border border-dashed border-line px-4 py-3 text-center text-[11px] text-muted">
          local test account: <code className="text-primary">dev@by-ai-lab.local</code> /{' '}
          <code className="text-primary">byailab-dev-password</code>
        </div>
      </div>
    </div>
  );
}