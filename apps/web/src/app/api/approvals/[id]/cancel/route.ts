import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@by-ai-lab/database';
import { getSessionUser } from '@/lib/auth';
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
    const record = await service.cancel(id, user.id);
    return NextResponse.json({ success: true, approval: record });
  } catch (err) {
    const e = err as { code?: string; message: string };
    const status = e.code === 'FORBIDDEN' ? 403 : e.code === 'NOT_FOUND' ? 404 : 409;
    return NextResponse.json({ success: false, error: { code: e.code ?? 'ERROR', message: e.message } }, { status });
  }
}
