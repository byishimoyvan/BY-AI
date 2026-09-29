import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@by-ai-lab/database';
import { RequestPipeline } from '@by-ai-lab/router';
import { getSessionUser } from '@/lib/auth';
import { createRunner, getConfig } from '@/lib/agent';

/** Shared Phase 72 router for the web chat endpoint. */
const webChatPipeline = new RequestPipeline();

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object({
  message: z.string().min(1).max(8000),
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
  const message = parsed.data.message;

  // Resolve or create the agent session.
  let sessionId = parsed.data.sessionId;
  if (cfg.demoMode || !sessionId) {
    const session = await prisma.agentSession.create({
      data: {
        userId: user.id,
        title: message.slice(0, 60),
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
      data: { sessionId, role: 'user', content: message },
    });
  }

  // ---- Phase 72 gate: a local question (time, date, math, greeting) is
  // answered in pure code and never touches the agent runner or the model.
  const local = webChatPipeline.solveLocal(message);
  if (local) {
    const encoder = new TextEncoder();
    const localStream = new ReadableStream({
      async start(controller) {
        const wrap = (event: string, data: unknown) =>
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        wrap('agent.started', {});
        wrap('agent.completed', { taskId: '', response: local.answer, iterations: 0 });
        if (!cfg.demoMode) {
          await prisma.agentMessage.create({ data: { sessionId, role: 'assistant', content: local.answer } });
          await prisma.agentSession.update({ where: { id: sessionId }, data: { status: 'completed' } });
        }
        wrap('done', { taskId: '', status: 'COMPLETED' });
        controller.close();
      },
    });
    return new Response(localStream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  }

  const runner = createRunner();

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      let completed = false;
      let finalResponse = '';
      let finalTaskId = '';
      let finalStatus = 'FAILED';

      runner.on(async (ev) => {
        switch (ev.type) {
          case 'agent.started':
            send('agent.started', {});
            break;
          case 'agent.thinking':
            send('agent.thinking', { step: ev.step });
            break;
          case 'agent.plan_created':
            send('agent.plan_created', { plan: ev.plan });
            break;
          case 'tool.selected':
            send('tool.selected', { tool: ev.tool, input: ev.input });
            break;
          case 'tool.started':
            send('tool.started', { tool: ev.tool });
            break;
          case 'tool.progress':
            send('tool.progress', { tool: ev.tool, message: ev.message });
            break;
          case 'approval.required':
            send('approval.required', {
              approvalId: ev.approvalId,
              tool: ev.tool,
              reason: ev.reason,
              risk: ev.risk,
              input: ev.input,
              sessionId,
            });
            break;
          case 'approval.approved':
            send('approval.approved', { approvalId: ev.approvalId, tool: ev.tool });
            break;
          case 'approval.rejected':
            send('approval.rejected', { approvalId: ev.approvalId, tool: ev.tool });
            break;
          case 'tool.completed':
            send('tool.completed', { tool: ev.tool, result: ev.result, mode: ev.mode });
            break;
          case 'tool.failed':
            send('tool.failed', { tool: ev.tool, error: ev.error });
            break;
          case 'agent.completed':
            completed = true;
            finalResponse = ev.response;
            finalTaskId = ev.taskId;
            finalStatus = 'COMPLETED';
            send('agent.completed', { taskId: ev.taskId, response: ev.response, iterations: ev.iterations });
            break;
          case 'agent.failed':
            completed = true;
            finalStatus = 'FAILED';
            send('agent.failed', { taskId: ev.taskId, error: ev.error });
            break;
        }
      });

      try {
        const result = await runner.run({
          userId: user.id,
          sessionId,
          goal: message,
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
        send('error', { message: err instanceof Error ? err.message : String(err) });
        completed = true;
      } finally {
        if (completed) {
          send('done', { taskId: finalTaskId, status: finalStatus });
        }
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}