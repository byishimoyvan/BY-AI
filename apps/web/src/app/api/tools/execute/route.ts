import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSessionUser } from '@/lib/auth';
import { createRegistry, getWorkspaceRoot } from '@/lib/agent';
import { PermissionService } from '@by-ai-lab/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object({
  toolId: z.string(),
  input: z.record(z.unknown()),
});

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

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid request.' } }, { status: 400 });
  }

  const { toolId, input } = parsed.data;
  const permission = new PermissionService();
  const risk = permission.riskLevel(toolId);

  if (risk === 'BLOCKED') {
    return NextResponse.json({ success: false, error: { code: 'TOOL_BLOCKED', message: `${toolId} is blocked.` } }, { status: 403 });
  }

  if (risk !== 'SAFE') {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: 'APPROVAL_REQUIRED',
          message: 'This tool requires approval. Use the chat agent or the approvals flow.',
        },
      },
      { status: 403 }
    );
  }

  const registry = createRegistry();

  try {
    const validated = registry.validateInput(toolId, input);
    const ctx = {
      userId: user.id,
      sessionId: 'manual',
      workspace: getWorkspaceRoot(),
      authorizedDirectories: [getWorkspaceRoot()],
      authorizedEnvironments: [],
    };
    const result = await registry.execute(toolId, validated, ctx);
    return NextResponse.json({ success: true, result });
  } catch (err) {
    const e = err as { message?: string };
    return NextResponse.json({ success: false, error: { code: 'TOOL_FAILED', message: (e.message ?? String(err)) as string } }, { status: 400 });
  }
}