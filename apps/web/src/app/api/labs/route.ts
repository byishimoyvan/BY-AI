import { NextResponse } from 'next/server';
import { prisma } from '@by-ai-lab/database';
import { getSessionUser } from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } }, { status: 401 });
  }
  const labs = await prisma.lab.findMany({ orderBy: { createdAt: 'asc' } });
  return NextResponse.json({ success: true, labs });
}