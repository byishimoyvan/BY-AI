import { randomUUID } from 'crypto';
import type { BYAIRuntime } from '@by-ai-lab/runtime';
import type { AgentEvent, AgentMode } from '@by-ai-lab/agent';
import { routeUserMessage } from '@by-ai-lab/agent';
import { RequestPipeline, RequestController, type HeavyHandler } from '@by-ai-lab/router';
import type { AgentDecideRequest, AgentSendResult, ApprovalPrompt, DesktopEvent } from '../shared/contract';
import { AGENT_MODES } from '../shared/contract';
import { summarizeToolResult } from './views';
import { pushBootLog } from './boot-log';
import { attachmentManager } from './attachment-store';

type Emitter = (event: DesktopEvent) => void;

/** A renderer-supplied reference to an already-stored file (Phase 73). */
export interface AttachmentRef {
  id: string;
  name: string;
}

interface PendingApproval {
  prompt: ApprovalPrompt;
  resolve: (decision: 'APPROVED' | 'REJECTED' | 'EXPIRED') => void;
  timer: NodeJS.Timeout;
}

interface ActiveRun {
  runId: string;
  goal: string;
  mode: AgentMode;
  pending: Map<string, PendingApproval>;
}

/** Hard ceiling for one interactive approval prompt. */
const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Drives the EXISTING BY AI agent that lives inside the shared runtime.
 *
 * There is no second engine here: this class only subscribes to the same
 * `AgentRunner` events the CLI subscribes to, forwards them to the window and
 * turns an approval prompt into a real `runtime.approval.approve/reject` call
 * so the same permission + approval layer decides, in the same order, for both
 * interfaces.
 *
 * Phase 72: every message is classified by the shared `RequestPipeline` FIRST.
 * A FAST_LOCAL request (the time, today's date, arithmetic, a greeting) is
 * answered from the OS clock and pure code and never reaches `connectAgent()`,
 * the model, the planner, the tools or the task queue. It is answered while a
 * long agent task is still running, and it is cancellable through the same
 * STOP button.
 */
export class AgentBridge {
  private runtime: BYAIRuntime;
  private emit: Emitter;
  private handlerAttached = false;
  private active: ActiveRun | null = null;
  /**
   * The controller for the request currently being processed. It exists so STOP
   * aborts real work instead of only clearing a spinner.
   */
  private controller: RequestController | null = null;
  private readonly pipeline: RequestPipeline;

  constructor(runtime: BYAIRuntime, emit: Emitter) {
    this.runtime = runtime;
    this.emit = emit;
    this.pipeline = new RequestPipeline({
      diagnostics: undefined,
      // AgentRunner has no abort of its own, so a pipeline deadline on the heavy
      // path would report a TIMEOUT it could not actually enforce - a lie. The
      // real bounds are the provider's per-call deadline and maxIterations.
      // FAST_LOCAL is synchronous and finishes in microseconds either way.
      timeouts: {
        NORMAL_AI: 0,
        VOICE: 0,
        CODE: 0,
        KNOWLEDGE: 0,
        WEB_RESEARCH: 0,
        SECURITY: 0,
        DEVICE: 0,
        REMOTE_ACTION: 0,
        FILE_OPERATION: 0,
        PROJECT: 0,
        COMPLEX_AGENT: 0,
      },
    });
  }

  private now(): string {
    return new Date().toISOString();
  }

  private log(level: 'info' | 'warn' | 'error' | 'agent' | 'tool' | 'approval' | 'security', text: string): void {
    this.emit({ type: 'log', level, text, at: this.now() });
  }

  /** Connects the shared agent once and attaches a single event listener. */
  private async ensureAgent(): Promise<{ ok: boolean; reason?: string }> {
    const connected = await this.runtime.connectAgent();
    if (!connected.ok) return connected;
    if (!this.handlerAttached && this.runtime.agent) {
      this.handlerAttached = true;
      this.runtime.agent.on((event) => this.onAgentEvent(event));
    }
    return { ok: true };
  }

  async send(text: string, mode: AgentMode, attachments: AttachmentRef[] = []): Promise<AgentSendResult> {
    const goal = text.trim();
    if (!goal) return { ok: false, error: 'Empty message.' };
    if (!AGENT_MODES.includes(mode)) return { ok: false, error: `Unknown mode: ${mode}` };

    // A message with an attached file is never local: the question is about the
    // file, so only the heavy path (model + tools) can answer it honestly.
    if (attachments.length > 0) {
      return this.runHeavy(goal, mode, attachments);
    }

    // ---- Phase 72 gate. This runs BEFORE connectAgent(), before the busy
    // check and before any task is created, so a local question costs nothing
    // even when no model is installed and no model is reachable.
    const decision = this.pipeline.classify({ text: goal });
    if (decision.category === 'FAST_LOCAL') {
      return this.sendLocal(goal, mode);
    }

    // ---- Phase 76 knowledge gate. Study/learn requests run the knowledge
    // path: model answer over retrieved knowledge/memory — NEVER the planner
    // or tool pipeline, so git/project/shell tools are structurally out of
    // reach for "study X" (root cause of the git-on-study incident).
    const route = routeUserMessage(goal);
    if (route.intent === 'KNOWLEDGE_STUDY' || route.intent === 'KNOWLEDGE_QUERY') {
      return this.runKnowledge(goal, mode, route.reason);
    }

    return this.runHeavy(goal, mode, []);
  }

  /** Runs the real agent path (model + planner + tools) for one request. */
  private async runHeavy(
    goal: string,
    mode: AgentMode,
    attachments: AttachmentRef[]
  ): Promise<AgentSendResult> {
    if (this.active) {
      return { ok: false, error: 'The agent is already working on a task. Wait for it to finish.' };
    }

    const connected = await this.ensureAgent();
    if (!connected.ok) {
      return {
        ok: false,
        error: `Agent unavailable: ${connected.reason ?? 'unknown reason'}. The rest of BY AI (status, doctor, projects, approvals) still works.`,
      };
    }

    const agent = this.runtime.agent;
    if (!agent) return { ok: false, error: 'Agent is not connected.' };

    this.runtime.agentMode = mode;
    const runId = randomUUID();
    const sessionId = randomUUID();
    this.active = { runId, goal, mode, pending: new Map() };

    this.emit({ type: 'agent.started', runId, goal, mode });
    this.log('agent', `run ${runId.slice(0, 8)} started (mode ${mode})`);

    // The agent's own task id is the only honest source for it; the router's
    // diagnostic record has no task id because a routed request may never have
    // created one.
    let agentTaskId: string | undefined;

    const heavy: HeavyHandler = async (_decision, _request, _ctl, flags) => {
      flags.plannerUsed = true;
      const out = await agent.run({
        userId: this.runtime.localUserId,
        sessionId,
        goal,
        maxIterations: this.runtime.config.maxAgentIterations,
      });
      agentTaskId = out.taskId;
      return {
        text: out.response,
        modelUsed: true,
        toolsUsed: [],
        plannerUsed: true,
      };
    };

    try {
      this.controller = new RequestController();

      // A message carrying a file is never local, even when its words look
      // local ("what time is it" + a file still needs the model to read the
      // file). The pipeline's internal classifier would answer it instantly
      // and never reach the file, so a file-bearing request runs the agent
      // directly; only file-free requests go through the router.
      if (attachments.length > 0) {
        const agentGoal = await this.goalWithAttachments(goal, attachments);
        const out = await agent.run({
          userId: this.runtime.localUserId,
          sessionId,
          goal: agentGoal,
          maxIterations: this.runtime.config.maxAgentIterations,
        });
        agentTaskId = out.taskId;
        return {
          ok: true,
          runId,
          taskId: out.taskId,
          status: 'COMPLETED',
          response: out.response,
        };
      }

      const result = await this.pipeline.handle({ text: goal }, heavy, this.controller);
      switch (result.outcome) {
        case 'SUCCESS':
          return {
            ok: true,
            runId,
            taskId: agentTaskId,
            status: 'COMPLETED',
            response: result.text,
          };
        case 'CANCELLED':
          return { ok: false, runId, error: 'Stopped.' };
        case 'TIMEOUT':
          return { ok: false, runId, error: result.text };
        default:
          return { ok: false, runId, error: result.error ?? result.text };
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emit({ type: 'agent.failed', taskId: '', error: message });
      return { ok: false, runId, error: message };
    } finally {
      this.rejectAllPending();
      this.active = null;
      this.controller = null;
    }
  }

  /**
   * Attached files reach the agent as read-only references to their stored
   * paths. The renderer never supplies a path: it is resolved from the store by
   * id, so a compromised renderer cannot point the agent at an arbitrary file.
   */
  private async goalWithAttachments(goal: string, attachments: AttachmentRef[]): Promise<string> {
    const resolved: string[] = [];
    for (const ref of attachments) {
      const record = await attachmentManager().get(ref.id);
      if (record) {
        resolved.push(`[Attached file "${record.originalName}" at "${record.storedPath}"]`);
      }
    }
    if (resolved.length === 0) return goal;
    return `${goal}\n\nUser attached the following files (available only via read tools, do not execute them):\n${resolved.join('\n')}`;
  }

  /**
   * Answers a local question with no model, no tools and no task, and reports
   * the answer through the SAME events the window already understands, so the
   * renderer needs no special case and the answer persists like any other reply.
   */
  private async sendLocal(goal: string, mode: AgentMode): Promise<AgentSendResult> {
    const runId = randomUUID();
    const controller = new RequestController();
    this.controller = controller;

    this.emit({ type: 'agent.started', runId, goal, mode });

    // Reached only if the router classified something as FAST_LOCAL that the
    // local handlers cannot answer. Failing loudly here is correct: it means the
    // router promised a local answer and did not deliver one.
    const forbidden: HeavyHandler = async () => {
      throw new Error(`ROUTER_MISS: "${goal}" was classified FAST_LOCAL but no local handler answered it.`);
    };

    try {
      const result = await this.pipeline.handle({ text: goal }, forbidden, controller);
      this.log(
        'agent',
        `local ${result.category} answered in ${result.latencyMs}ms (model used: ${result.modelUsed})`
      );

      if (result.outcome === 'SUCCESS') {
        this.emit({ type: 'message.delta', content: result.text });
        this.emit({
          type: 'agent.completed',
          taskId: '',
          response: result.text,
          status: 'COMPLETED',
          iterations: 0,
        });
        return { ok: true, runId, taskId: '', status: 'COMPLETED', response: result.text };
      }

      if (result.outcome === 'CANCELLED') {
        this.emit({ type: 'agent.cancelled', runId });
        return { ok: false, runId, error: 'Stopped.' };
      }

      this.emit({ type: 'agent.failed', taskId: '', error: result.error ?? result.text });
      return { ok: false, runId, error: result.text };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emit({ type: 'agent.failed', taskId: '', error: message });
      return { ok: false, runId, error: message };
    } finally {
      this.controller = null;
    }
  }

  /**
   * Phase 76 knowledge path: study/learn questions are answered by the model
   * over retrieved knowledge + memory. NO planner, NO tools, NO git, NO
   * project mutations — structurally impossible here because the agent loop
   * is never entered. Thinking status is shown via the standard events.
   */
  private async runKnowledge(goal: string, mode: AgentMode, reason: string): Promise<AgentSendResult> {
    const runId = randomUUID();
    const controller = new RequestController();
    if (this.active) {
      return { ok: false, error: 'The agent is already working on a task. Wait for it to finish.' };
    }
    this.active = { runId, goal, mode, pending: new Map() };
    this.controller = controller;
    this.emit({ type: 'agent.started', runId, goal, mode });
    this.emit({ type: 'agent.thinking', step: 'Studying' });
    this.log('agent', `knowledge path (${reason}): studying "${goal.slice(0, 60)}"`);

    try {
      const connected = await this.ensureAgent();
      if (!connected.ok) {
        this.emit({ type: 'agent.failed', taskId: '', error: 'AI model unavailable.' });
        return { ok: false, runId, error: 'The AI model is not reachable right now. Local answers (time, date, math) still work.' };
      }
      const agent = this.runtime.agent;
      if (!agent) {
        this.emit({ type: 'agent.failed', taskId: '', error: 'AI model unavailable.' });
        return { ok: false, runId, error: 'The AI model is not reachable right now.' };
      }

      // Retrieval ONLY — no tool execution, no plan, no project inspection.
      const retrieval = await this.runtime.retrieveAgentContext(goal, this.runtime.localUserId).catch(() => null);
      const provider = this.runtime.aiProviderResolution().ok ? (this.runtime as unknown as { provider?: unknown }).provider : null;

      // Use the conversational engine from packages/agent through the runner's
      // provider — but without entering the tool loop. The direct provider
      // call keeps this path structurally tool-free.
      const { ConversationalEngine } = (await import('@by-ai-lab/agent')) as typeof import('@by-ai-lab/agent');
      const engine = new ConversationalEngine({
        provider: {
          generate: (msgs, opts) => (agent as unknown as { config: { provider: { generate: (m: unknown, o: unknown) => Promise<{ content: string; finishReason: string }> } } }).config.provider.generate(msgs, opts),
          stream: async function* () {
            yield { type: 'done' as const };
          },
          embed: async () => [],
          embeddingsConfigured: false,
        } as never,
        buildContext: () => '',
      });
      const result = await engine.handle(goal, { retrieval: retrieval ?? undefined });

      if (!result.answer) {
        const detail = result.error ?? 'The model returned no answer.';
        this.emit({ type: 'agent.failed', taskId: '', error: detail });
        return { ok: false, runId, error: 'I couldn\'t finish studying this material. The technical detail is in Developer Diagnostics.' };
      }

      this.emit({ type: 'message.delta', content: result.answer });
      this.emit({ type: 'agent.completed', taskId: '', response: result.answer, status: 'COMPLETED', iterations: 0 });
      this.log('agent', `knowledge answer ready (intent ${result.intent})`);
      return { ok: true, runId, taskId: '', status: 'COMPLETED', response: result.answer };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emit({ type: 'agent.failed', taskId: '', error: message });
      return { ok: false, runId, error: 'I couldn\'t finish studying this material. The technical detail is in Developer Diagnostics.' };
    } finally {
      this.active = null;
      this.controller = null;
    }
  }

  /** Resolves an approval prompt raised by the agent. */
  async decide(req: AgentDecideRequest): Promise<{ ok: boolean }> {
    const run = this.active;
    if (!run) return { ok: false };
    const pending = run.pending.get(req.token);
    if (!pending) return { ok: false };

    clearTimeout(pending.timer);
    run.pending.delete(req.token);

    const approve = req.decision === 'approve';
    try {
      if (approve) {
        await this.runtime.approval.approve(pending.prompt.approvalId, this.runtime.localUserId);
      } else {
        await this.runtime.approval.reject(pending.prompt.approvalId, this.runtime.localUserId);
      }
    } catch (err) {
      // The approval may have expired while the window was open. Report it and
      // still unblock the agent so the run never hangs.
      this.log('warn', `approval ${pending.prompt.approvalId.slice(0, 8)} could not be recorded: ${errText(err)}`);
    }
    pending.resolve(approve ? 'APPROVED' : 'REJECTED');
    return { ok: true };
  }

  /**
   * The agent runner has no hard abort, so cancelling rejects every pending
   * approval - which immediately unblocks the run - and says so plainly.
   */
  cancel(): { ok: boolean; detail: string } {
    const run = this.active;
    const controller = this.controller;
    if (!run && !controller) return { ok: false, detail: 'No agent task is running.' };

    if (controller) {
      controller.cancel('user');
    }
    if (run) {
      const count = run.pending.size;
      this.rejectAllPending();
      this.log('warn', `cancel requested: ${count} pending approval(s) rejected; the run will stop at its next checkpoint.`);
      return { ok: true, detail: 'Pending approvals rejected. The agent stops at its next checkpoint.' };
    }
    return { ok: true, detail: 'Stopped.' };
  }

  private rejectAllPending(): void {
    const run = this.active;
    if (!run) return;
    for (const [, pending] of run.pending) {
      clearTimeout(pending.timer);
      try {
        void this.runtime.approval.reject(pending.prompt.approvalId, this.runtime.localUserId).catch(() => undefined);
      } catch {
        /* the approval is already gone */
      }
      pending.resolve('REJECTED');
    }
    run.pending.clear();
  }

  private async onAgentEvent(event: AgentEvent): Promise<void> {
    switch (event.type) {
      case 'agent.thinking':
        this.emit({ type: 'agent.thinking', step: event.step });
        return;

      case 'agent.plan_created':
        this.emit({
          type: 'agent.plan',
          steps: event.plan.steps.map((s) => ({ description: s.description, tool: s.tool })),
        });
        return;

      case 'agent.retrieval':
        this.emit({
          type: 'agent.context',
          engines: (event.reports ?? []).map((r) => r.engine),
          sources: event.sources.length,
          warnings: event.warnings ?? [],
          // Honest citations: only sources actually retrieved this turn.
          knowledgeSources: (event.sources ?? [])
            .filter((s) => s.kind === 'knowledge')
            .map((s) => s.name)
            .slice(0, 5),
        });
        return;

      case 'agent.local_fallback':
        this.emit({ type: 'agent.local_fallback', reason: event.reason, tool: event.tool });
        return;

      case 'tool.selected':
        this.emit({ type: 'tool.selected', tool: event.tool });
        return;

      case 'tool.started':
        this.emit({ type: 'tool.started', tool: event.tool });
        return;

      case 'tool.progress':
        this.emit({ type: 'tool.progress', tool: event.tool, message: event.message });
        return;

      case 'tool.completed':
        this.emit({ type: 'tool.completed', tool: event.tool, summary: summarizeToolResult(event.result) });
        return;

      case 'tool.failed':
        this.emit({ type: 'tool.failed', tool: event.tool, error: event.error });
        return;

      case 'change_set':
        this.emit({
          type: 'change_set',
          path: event.path,
          created: event.created,
          diff: (event.diff ?? '').split('\n').slice(0, 60).join('\n'),
        });
        return;

      case 'message.delta':
        this.emit({ type: 'message.delta', content: event.content });
        return;

      case 'approval.required':
        await this.onApprovalRequired(event);
        return;

      case 'approval.approved':
        this.emit({
          type: 'approval.resolved',
          approvalId: event.approvalId,
          tool: event.tool,
          decision: 'APPROVED',
        });
        return;

      case 'approval.rejected':
        this.emit({
          type: 'approval.resolved',
          approvalId: event.approvalId,
          tool: event.tool,
          decision: 'REJECTED',
        });
        return;

      case 'agent.completed':
        this.emit({
          type: 'agent.completed',
          taskId: event.taskId,
          response: event.response,
          status: 'COMPLETED',
          iterations: event.iterations,
        });
        return;

      case 'agent.failed':
        this.emit({ type: 'agent.failed', taskId: event.taskId, error: event.error });
        return;

      default:
        return;
    }
  }

  /** Blocks the agent run until the user decides, or the prompt times out. */
  private onApprovalRequired(
    event: Extract<AgentEvent, { type: 'approval.required' }>
  ): Promise<void> {
    const run = this.active;
    if (!run) {
      // No window attached to this run: reject rather than stall the agent.
      return this.runtime.approval
        .reject(event.approvalId, this.runtime.localUserId)
        .then(() => undefined)
        .catch(() => undefined);
    }

    const prompt: ApprovalPrompt = {
      token: randomUUID(),
      approvalId: event.approvalId,
      tool: event.tool,
      reason: event.reason,
      risk: event.risk,
      input: event.input,
    };

    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (!run.pending.delete(prompt.token)) return;
        this.log('warn', `approval for ${event.tool} timed out after ${APPROVAL_TIMEOUT_MS / 1000}s - auto-rejected.`);
        void this.runtime.approval
          .reject(prompt.approvalId, this.runtime.localUserId)
          .catch(() => undefined);
        this.emit({ type: 'approval.resolved', approvalId: prompt.approvalId, tool: event.tool, decision: 'EXPIRED' });
        resolve();
      }, APPROVAL_TIMEOUT_MS);

      run.pending.set(prompt.token, {
        prompt,
        timer,
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
      });

      this.emit({ type: 'approval.request', prompt });
      pushBootLog('info', `approval requested for ${event.tool} (${event.risk})`);
    });
  }
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
