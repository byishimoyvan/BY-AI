import { NextRequest, NextResponse } from 'next/server';

import { z } from 'zod';
import { prisma } from '@by-ai-lab/database';
import { getSessionUser } from '@/lib/auth';
import { createRunner, getConfig } from '@/lib/agent';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object({
  goal: z.string().min(1).max(8000),
  sessionId: z.string().cuid().optional(),
});

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return json(401, { success: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' } });
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return json(400, { success: false, error: { code: 'BAD_REQUEST', message: 'Invalid JSON body.' } });
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return json(400, { success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid request.' } });
  }

  const cfg = getConfig();
  const goal = parsed.data.goal;

  // Resolve or create the agent session.
  let sessionId = parsed.data.sessionId;
  if (cfg.demoMode || !sessionId) {
    const session = await prisma.agentSession.create({
      data: {
        userId: user.id,
        title: goal.slice(0, 60),
        status: 'active',
      },
    });
    sessionId = session.id;
  } else {
    const session = await prisma.agentSession.findUnique({ where: { id: sessionId } });
    if (!session || session.userId !== user.id) {
      return json(403, { success: false, error: { code: 'FORBIDDEN', message: 'Session does not belong to you.' } });
    }
  }

  // Persist the user message.
  if (!cfg.demoMode) {
    await prisma.agentMessage.create({
      data: { sessionId, role: 'user', content: goal },
    });
  }

  const runner = createRunner();
  let finalResponse = '';
  let finalTaskId = '';
  let finalStatus = 'FAILED';

  try {
    const result = await runner.run({
      userId: user.id,
      sessionId,
      goal,
      maxIterations: cfg.maxIterations,
    });
    finalResponse = finalResponse || result.response;
    finalTaskId = finalTaskId || result.taskId;

    if (!cfg.demoMode && finalResponse) {
      await prisma.agentMessage.create({
        data: { sessionId, role: 'assistant', content: finalResponse },
      });
    }
    if (!cfg.demoMode && finalTaskId) {
      await prisma.agentSession.update({
        where: { id: sessionId },
        data: { status: finalStatus === 'COMPLETED' ? 'completed' : 'active' },
      });
    }
  } catch (err) {
    return json(500, {
      success: false,
      error: { code: 'AGENT_FAILED', message: err instanceof Error ? err.message : String(err) },
    });
  }

  return json(200, { success: true, taskId: finalTaskId, response: finalResponse, status: finalStatus });
}

function json(status: number, body: unknown) {
  return NextResponse.json(body, {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
