import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { destroySession, SESSION_COOKIE, clearSessionCookie } from '@/lib/auth';

export async function POST(_req: NextRequest) {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  await destroySession(token);
  await clearSessionCookie();
  return NextResponse.json({ success: true });
}

export const runtime = 'nodejs';