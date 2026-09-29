import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import crypto from 'crypto';
import { prisma } from '@by-ai-lab/database';
import { getSessionUser } from '@/lib/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createSchema = z.object({
  name: z.string().min(1).max(200),
  type: z.enum(['pdf', 'txt', 'markdown', 'docx', 'code', 'url', 'notes']),
  content: z.string().max(2_000_000).optional(),
  collectionId: z.string().cuid().optional(),
});

export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } }, { status: 401 });
  }

  const [sources, collections, chunks] = await Promise.all([
    prisma.knowledgeSource.findMany({ orderBy: { updatedAt: 'desc' }, take: 100 }),
    prisma.knowledgeCollection.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.knowledgeChunk.count(),
  ]);

  return NextResponse.json({ success: true, sources, collections, chunkCount: chunks });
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
    return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid knowledge source.' } }, { status: 400 });
  }

  const source = await prisma.knowledgeSource.create({
    data: {
      name: parsed.data.name,
      type: parsed.data.type,
      content: parsed.data.content,
      status: 'READY',
      hash: crypto.createHash('sha256').update(parsed.data.content ?? '').digest('hex'),
      sizeBytes: Buffer.byteLength(parsed.data.content ?? '', 'utf-8'),
      collectionId: parsed.data.collectionId ?? null,
    },
  });

  // Store raw content as a single chunk, with embedding pending (indexing enabled in a later phase).
  const raw = parsed.data.content ?? '';
  if (raw.length > 0) {
    const chunkSize = 1500;
    for (let i = 0; i < raw.length; i += chunkSize) {
      await prisma.knowledgeChunk.create({
        data: {
          sourceId: source.id,
          content: raw.slice(i, i + chunkSize),
          chunkIndex: Math.floor(i / chunkSize),
        },
      });
    }
  }

  return NextResponse.json({ success: true, source });
}