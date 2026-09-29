import { NextResponse } from 'next/server';
import { prisma } from '@by-ai-lab/database';
import { getSessionUser } from '@/lib/auth';
import { redact } from '@by-ai-lab/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } }, { status: 401 });
  }
  const { id } = await ctx.params;

  const session = await prisma.agentSession.findUnique({
    where: { id },
    include: {
      tasks: true,
      messages: { orderBy: { createdAt: 'asc' }, take: 200 },
    },
  });
  if (!session || session.userId !== user.id) {
    return NextResponse.json({ success: false, error: { code: 'NOT_FOUND', message: 'Session not found.' } }, { status: 404 });
  }

  const approvals = await prisma.approvalRequest.findMany({
    where: { sessionId: id },
    orderBy: { createdAt: 'asc' },
  });

  return NextResponse.json({
    success: true,
    session,
    approvals: approvals.map((a) => ({ ...a, input: redact(a.input) })),
  });
}