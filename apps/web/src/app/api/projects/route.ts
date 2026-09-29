import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@by-ai-lab/database';
import { getSessionUser } from '@/lib/auth';
import { getWorkspaceRoot } from '@/lib/agent';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(2000).optional(),
  language: z.string().max(50).optional(),
  framework: z.string().max(50).optional(),
});

export async function GET(_req: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } }, { status: 401 });
  }
  const projects = await prisma.project.findMany({
    where: { ownerId: user.id },
    orderBy: { updatedAt: 'desc' },
    include: { _count: { select: { files: true } } },
  });
  return NextResponse.json({ success: true, projects });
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
    return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid project fields.' } }, { status: 400 });
  }

  const slug = parsed.data.name.toLowerCase().trim().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '');
  const path = `projects/${slug}`;
  const root = getWorkspaceRoot();

  // Ensure the project directory stays inside the workspace.
  const fs = require('fs');
  const pathModule = require('path');
  const target = pathModule.resolve(root, path);
  if (!target.startsWith(pathModule.resolve(root))) {
    return NextResponse.json({ success: false, error: { code: 'PATH_NOT_AUTHORIZED', message: 'Invalid project path.' } }, { status: 400 });
  }

  fs.mkdirSync(target, { recursive: true });

  const project = await prisma.project.create({
    data: {
      name: parsed.data.name,
      description: parsed.data.description,
      path,
      language: parsed.data.language,
      framework: parsed.data.framework,
      ownerId: user.id,
    },
  });

  return NextResponse.json({ success: true, project });
}