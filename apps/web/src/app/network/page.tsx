'use client';

import * as React from 'react';
import { Badge, Button, Card, EmptyState, Field, Input, StatusDot } from '@/components/ui';

interface Service {
  id: string;
  name: string;
  port: number | null;
  status: string;
  url?: string | null;
}

interface Device {
  id: string;
  name: string;
  host: string;
  authorized: boolean;
  services: Service[];
}

interface Environment {
  id: string;
  name: string;
  description?: string | null;
  authorized: boolean;
  metadata?: Record<string, unknown> | null;
  devices: Device[];
}

export default function NetworkPage() {
  const [environments, setEnvironments] = React.useState<Environment[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [showAdd, setShowAdd] = React.useState(false);
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [showDevice, setShowDevice] = React.useState<string | null>(null);
  const [deviceName, setDeviceName] = React.useState('');
  const [deviceHost, setDeviceHost] = React.useState('');

  const load = React.useCallback(async () => {
    try {
      const res = await fetch('/api/network/environments');
      if (!res.ok) throw new Error('Failed to load environments');
      const data = await res.json();
      setEnvironments(data.environments ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    load();
  }, [load]);

  const addEnv = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/network/environments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), description: description || undefined }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error?.message ?? 'Failed to create environment');
      setName('');
      setDescription('');
      setShowAdd(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const addDevice = async () => {
    if (!showDevice || !deviceName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/network/devices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ environmentId: showDevice, name: deviceName.trim(), host: deviceHost.trim() || 'localhost' }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error?.message ?? 'Failed to register device');
      setDeviceName('');
      setDeviceHost('');
      setShowDevice(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const totalDevices = environments.reduce((n, e) => n + e.devices.length, 0);

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Network Lab</h1>
          <p className="text-xs text-muted">
            Authorized environments · {environments.length} environments · {totalDevices} devices
          </p>
        </div>
        <Button variant="gold" onClick={() => setShowAdd(true)}>Add environment</Button>
      </div>

      <div className="mb-6 rounded-md border border-primary/30 bg-primary/5 px-4 py-3 text-xs text-muted">
        Devices registered here represent environments BY AI may scan or interact with. Network tools are currently{' '}
        <span className="font-semibold text-primary">disabled</span> — enable them in settings when an authorized lab is available.
        Nothing is scanned without an explicit, authorized environment.
      </div>

      {error && <div className="mb-4 rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">{error}</div>}

      {showAdd && (
        <Card className="mb-6">
          <div className="p-5">
            <h3 className="mb-3 text-sm font-semibold">New environment</h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Name">
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="dev-env-01" autoFocus />
              </Field>
              <Field label="Description" hint="Optional">
                <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Local Raspberry Pi cluster" />
              </Field>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setShowAdd(false)}>Cancel</Button>
              <Button variant="gold" disabled={busy || !name.trim()} onClick={addEnv}>{busy ? 'Creating…' : 'Create'}</Button>
            </div>
          </div>
        </Card>
      )}

      {showDevice && (
        <Card className="mb-6">
          <div className="p-5">
            <h3 className="mb-3 text-sm font-semibold">Register device</h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Device name">
                <Input value={deviceName} onChange={(e) => setDeviceName(e.target.value)} placeholder="raspberrypi-04" autoFocus />
              </Field>
              <Field label="Host" hint="IP or hostname reachable from this machine">
                <Input value={deviceHost} onChange={(e) => setDeviceHost(e.target.value)} placeholder="192.168.1.42" />
              </Field>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setShowDevice(null)}>Cancel</Button>
              <Button variant="gold" disabled={busy || !deviceName.trim()} onClick={addDevice}>{busy ? 'Registering…' : 'Register'}</Button>
            </div>
          </div>
        </Card>
      )}

      {loading ? (
        <div className="text-sm text-muted">Loading…</div>
      ) : environments.length === 0 ? (
        <EmptyState
          title="No authorized environments"
          description="Add an environment to begin mapping devices and services."
          action={<Button variant="gold" onClick={() => setShowAdd(true)}>Add environment</Button>}
        />
      ) : (
        <div className="space-y-4">
          {environments.map((e) => (
            <Card key={e.id}>
              <div className="p-4">
                <div className="flex items-start justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold">{e.name}</span>
                      <Badge tone={e.authorized ? 'ok' : 'warn'}>{e.authorized ? 'authorized' : 'not authorized'}</Badge>
                    </div>
                    {e.description && <p className="mt-0.5 text-xs text-muted">{e.description}</p>}
                  </div>
                  <Button variant="outline" onClick={() => setShowDevice(e.id)}>+ Device</Button>
                </div>

                {e.devices.length === 0 ? (
                  <div className="mt-3 rounded border border-dashed border-line px-3 py-3 text-xs text-muted">
                    No devices registered in this environment yet.
                  </div>
                ) : (
                  <ul className="mt-3 divide-y divide-line">
                    {e.devices.map((d) => (
                      <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <StatusDot tone={d.authorized ? 'ok' : 'muted'} pulse={d.authorized} />
                          <div>
                            <div className="text-sm">{d.name}</div>
                            <div className="font-mono text-[11px] text-muted">{d.host}</div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge tone={d.authorized ? 'ok' : 'muted'}>{d.authorized ? 'authorized' : 'pending'}</Badge>
                          {d.services.map((s) => (
                            <span key={s.id} className="rounded border border-line px-1.5 py-0.5 text-[11px] text-muted">
                              {s.name}{s.port ? `:${s.port}` : ''}
                            </span>
                          ))}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}