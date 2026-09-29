import { NextResponse } from 'next/server';
import { prisma } from '@by-ai-lab/database';
import { getSessionUser } from '@/lib/auth';
import { getConfig } from '@/lib/agent';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } }, { status: 401 });
  }

  const cfg = getConfig();
  let database: 'connected' | 'unavailable' = 'unavailable';
  try {
    await prisma.$queryRaw`SELECT 1`;
    database = 'connected';
  } catch {
    database = 'unavailable';
  }

  const global = await prisma.setting.findMany();

  return NextResponse.json({
    success: true,
    settings: {
      database,
      demoMode: cfg.demoMode,
      terminalEnabled: cfg.terminalEnabled,
      networkEnabled: cfg.networkEnabled,
      maxIterations: cfg.maxIterations,
      model: cfg.model,
      workspaceRoot: cfg.workspaceRoot,
      global: global.reduce((acc, s) => ({ ...acc, [s.key]: s.value }), {}),
    },
  });
}