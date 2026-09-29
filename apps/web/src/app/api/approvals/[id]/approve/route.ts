import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { prisma } from '@by-ai-lab/database';
import { ApprovalService } from '@by-ai-lab/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } }, { status: 401 });
  }

  const { id } = await ctx.params;
  const service = new ApprovalService(prisma);

  try {
    const record = await service.approve(id, user.id);
    return NextResponse.json({ success: true, approval: record });
  } catch (err) {
    const e = err as { code?: string; message: string };
    const status = e.code === 'FORBIDDEN' ? 403 : e.code === 'EXPIRED' || e.code === 'NOT_PENDING' ? 409 : 404;
    return NextResponse.json({ success: false, error: { code: e.code ?? 'ERROR', message: e.message } }, { status });
  }
}