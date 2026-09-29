import { redirect } from 'next/navigation';
import Link from 'next/link';
import { prisma } from '@by-ai-lab/database';
import { getSessionUser } from '@/lib/auth';
import { getConfig } from '@/lib/agent';
import { Badge, Card, CardHeader, EmptyState, StatusDot } from '@/components/ui';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Dashboard · BY AI LAB' };
export const dynamic = 'force-dynamic';

export default async function DashboardPage() {
  const user = await getSessionUser();
  if (!user) redirect('/login');

  const cfg = getConfig();

  const [projects, sources, chunkCount, labs, environments, activities] = await Promise.all([
    prisma.project.findMany({ where: { ownerId: user.id }, orderBy: { updatedAt: 'desc' }, take: 5 }),
    prisma.knowledgeSource.findMany({ orderBy: { createdAt: 'desc' }, take: 5 }),
    prisma.knowledgeChunk.count(),
    prisma.lab.count({ where: { status: 'running' } }),
    prisma.networkEnvironment.findMany({ include: { devices: true } }),
    prisma.activityLog.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' }, take: 6 }),
  ]);

  const allProjects = await prisma.project.count({ where: { ownerId: user.id } });

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-6">
        <h1 className="text-xl font-semibold">Dashboard</h1>
        <p className="mt-1 text-xs text-muted">
          Welcome{user.name ? `, ${user.name}` : ''}. This is the current state of your BY AI LAB workspace.
        </p>
      </div>

      {/* Agent */}
      <Card className="mb-4">
        <div className="flex items-center justify-between px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded border border-primary/40 bg-primary/10">
              <span className="text-xs font-bold text-primary">AI</span>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="flex items-center gap-1.5 text-sm font-semibold">
                  <StatusDot tone={cfg.demoMode ? 'warn' : 'ok'} pulse />
                  {cfg.demoMode ? 'DEMO' : 'READY'}
                </span>
                {cfg.demoMode && <Badge tone="warn">demo mode</Badge>}
              </div>
              <div className="text-xs text-muted">
                Model: <Link href="/settings" className="text-primary">{cfg.model.model}</Link>
                {cfg.model.configured ? '' : ' · not configured (run in demo)'}
              </div>
            </div>
          </div>
          <Link href="/chat" className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-black hover:bg-primary-dim">
            Open Chat
          </Link>
        </div>
      </Card>

      {/* Stats */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader title="Projects" description={`${allProjects} total`} actions={<Link href="/projects" className="text-xs text-primary">View</Link>} />
          <div className="px-5 py-4 text-3xl font-semibold">{allProjects}</div>
        </Card>
        <Card>
          <CardHeader title="Knowledge" description={`${chunkCount} indexed chunks`} actions={<Link href="/knowledge" className="text-xs text-primary">View</Link>} />
          <div className="px-5 py-4 text-3xl font-semibold">{sources.length}</div>
        </Card>
        <Card>
          <CardHeader title="Labs" description="Docker environments" actions={<Link href="/labs" className="text-xs text-primary">View</Link>} />
          <div className="px-5 py-4 text-3xl font-semibold">{labs}<span className="ml-2 text-sm text-muted">running</span></div>
        </Card>
        <Card>
          <CardHeader title="Network Lab" description="Authorized environments" actions={<Link href="/network" className="text-xs text-primary">View</Link>} />
          <div className="px-5 py-4 text-3xl font-semibold">
            {environments.length}
            <span className="ml-2 text-sm text-muted">/ {environments.filter((e) => e.authorized).length} authorized</span>
          </div>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        {/* Recent projects */}
        <Card>
          <CardHeader title="Recent Projects" actions={<Link href="/projects" className="text-xs text-primary">All projects</Link>} />
          <div className="px-5 py-3">
            {projects.length === 0 ? (
              <EmptyState title="No projects yet" description="Create your first project to get started." action={<Link href="/projects?new=1" className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-black">New Project</Link>} />
            ) : (
              <ul className="divide-y divide-line">
                {projects.map((p) => (
                  <li key={p.id}>
                    <Link href={`/projects/${p.id}`} className="flex items-center justify-between py-2.5 hover:text-primary">
                      <div>
                        <div className="text-sm font-medium">{p.name}</div>
                        <div className="text-xs text-muted">{p.framework || p.language || 'unspecified'} · {p.path}</div>
                      </div>
                      <span className="text-xs text-muted">{p.updatedAt.toLocaleDateString()}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>

        {/* Recent activity */}
        <Card>
          <CardHeader title="Recent Activity" actions={<Link href="/activity" className="text-xs text-primary">All activity</Link>} />
          <div className="px-5 py-3">
            {activities.length === 0 ? (
              <EmptyState title="No activity yet" description="Agent actions and approvals will appear here." />
            ) : (
              <ul className="divide-y divide-line">
                {activities.map((a) => (
                  <li key={a.id} className="flex items-center justify-between py-2.5">
                    <div className="min-w-0">
                      <div className="truncate text-sm">{a.action}</div>
                      {a.tool && <div className="truncate font-mono text-[11px] text-muted">{a.tool}</div>}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Badge tone={a.status === 'success' ? 'ok' : a.status === 'blocked' ? 'danger' : 'muted'}>{a.status}</Badge>
                      <span className="text-xs text-muted">{a.createdAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}