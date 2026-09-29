import { NextResponse } from 'next/server';
import { prisma } from '@by-ai-lab/database';
import { getSessionUser } from '@/lib/auth';
import { redact } from '@by-ai-lab/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } }, { status: 401 });
  }

  const rows = await prisma.approvalRequest.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });

  return NextResponse.json({
    success: true,
    approvals: rows.map((r) => ({
      id: r.id,
      toolId: r.toolId,
      risk: r.risk,
      reason: r.reason,
      status: r.status,
      input: redact(r.input),
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
    })),
  });
}