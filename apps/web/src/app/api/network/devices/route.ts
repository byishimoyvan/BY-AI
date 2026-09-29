import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@by-ai-lab/database';
import { getSessionUser } from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const deviceSchema = z.object({
  environmentId: z.string(),
  name: z.string().min(1).max(100),
  host: z.string().min(1).max(255),
});

export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } }, { status: 401 });
  }
  const devices = await prisma.authorizedDevice.findMany({
    include: { services: true },
    orderBy: { createdAt: 'asc' },
  });
  return NextResponse.json({ success: true, devices });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } }, { status: 401 });
  }
  let body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: { code: 'BAD_REQUEST', message: 'Invalid JSON body.' } }, { status: 400 });
  }
  const parsed = deviceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid device fields.' } }, { status: 400 });
  }
  const env = await prisma.networkEnvironment.findUnique({ where: { id: parsed.data.environmentId } });
  if (!env) {
    return NextResponse.json({ success: false, error: { code: 'NOT_FOUND', message: 'Environment not found.' } }, { status: 404 });
  }
  const device = await prisma.authorizedDevice.create({
    data: {
      environmentId: parsed.data.environmentId,
      name: parsed.data.name,
      host: parsed.data.host,
      authorized: env.authorized,
    },
  });
  return NextResponse.json({ success: true, device });
}