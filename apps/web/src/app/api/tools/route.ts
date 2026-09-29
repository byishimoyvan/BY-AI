import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { listTools } from '@/lib/agent';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } }, { status: 401 });
  }
  const tools = await listTools();
  return NextResponse.json({ success: true, tools });
}