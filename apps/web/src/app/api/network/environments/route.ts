import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@by-ai-lab/database';
import { getSessionUser } from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(2000).optional(),
  metadata: z.record(z.unknown()).optional(),
});

export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } }, { status: 401 });
  }
  const environments = await prisma.networkEnvironment.findMany({
    include: { devices: { include: { services: true } } },
    orderBy: { createdAt: 'asc' },
  });
  return NextResponse.json({ success: true, environments });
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
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid environment fields.' } }, { status: 400 });
  }
  const env = await prisma.networkEnvironment.create({
    data: {
      name: parsed.data.name,
      description: parsed.data.description,
      metadata: (parsed.data.metadata ?? {}) as object,
      authorized: false,
    },
  });
  return NextResponse.json({ success: true, environment: env });
}