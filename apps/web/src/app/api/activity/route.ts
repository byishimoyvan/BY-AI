import { NextResponse } from 'next/server';
import { prisma } from '@by-ai-lab/database';
import { getSessionUser } from '@/lib/auth';
import { redact } from '@by-ai-lab/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } }, { status: 401 });
  }

  const url = new URL(req.url);
  const limit = Number(url.searchParams.get('limit') ?? 50);
  const logs = await prisma.activityLog.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
    take: Math.min(limit, 200),
  });

  return NextResponse.json({
    success: true,
    activities: logs.map((l) => ({
      id: l.id,
      action: l.action,
      tool: l.tool,
      status: l.status,
      approved: l.approved,
      duration: l.duration,
      args: redact(l.args),
      createdAt: l.createdAt,
    })),
  });
}