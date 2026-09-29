import { AIProvider, AIMessage, AIToolDefinition, AIResponse } from '@by-ai-lab/ai';
import { ToolRegistry } from '@by-ai-lab/tools';
import { PermissionService, ApprovalError, PermissionError, redact, CommandError, ApprovalServiceLike } from '@by-ai-lab/security';
import { routeUserMessage, intentAllowsTool, ChatIntent } from './intent-router';
import { AgentPersistence } from './persistence';
import { AgentEvents } from './AgentEvents';
import { AgentMemory } from './AgentMemory';
import { SYSTEM_PROMPT, messagesForPlan, parsePlan } from './prompts';
import { heuristicPlan } from './heuristic-planner';
import { buildLocalToolCall, stuckLocalStep, summarizeLocalPlan } from './plan-executor';
import { AgentEvent, AgentPlanData, AgentRetrievalContext, AgentRunOptions, AgentStatus, AgentTrace } from './types';
import { AgentError, ApprovalTimeoutError, toAgentMessage } from './errors';
import { randomUUID } from 'crypto';

export type AgentMode = 'GENERAL' | 'DEVELOPER' | 'DEBUGGER' | 'RESEARCHER' | 'SECURITY';

export interface AgentRunnerConfig {
  db: AgentPersistence;
  registry: ToolRegistry;
  provider: AIProvider;
  permission: PermissionService;
  approval: ApprovalServiceLike;
  workspaceRoot: string;
  demoMode: boolean;
  maxIterations: number;
  approvalWaitTimeoutMs?: number;
  /**
   * Allow the deterministic offline fallback: when the live model is
   * unreachable (no credits / network error), step the existing plan through
   * the REAL tools, approvals and path security. Defaults to true in
   * non-demoMode. Never fabricates results — steps without safe deterministic
   * arguments stop the run with a clear reason.
   */
  localFallback?: boolean;
  mode?: AgentMode;
  projectContext?: string;
  /** Long-term memory + knowledge retrieval supplied by the runtime. */
  context?: {
    retrieve(goal: string, userId?: string): Promise<AgentRetrievalContext>;
  };
}

const API_TOOL_SCHEMA = {
  type: 'object',
  properties: { path: { type: 'string' } },
} as const;

export class AgentRunner {
  constructor(private config: AgentRunnerConfig) {}

  private events = new AgentEvents();
  private memory = new AgentMemory();
  private recentFailures: Array<{ tool: string; error: string; attempt: number }> = [];
  private contextBuffer: AgentRetrievalContext = { sources: [] };
  private trace: AgentTrace = {
    request: '',
    plan: null,
    toolCalls: [],
    approvals: [],
    changeSets: [],
    iterations: 0,
    status: 'IDLE',
  };

  on(cb: (event: AgentEvent) => void | Promise<void>) {
    this.events.on(cb);
  }

  /** A read-only view of the most recent run's trace (observability, no simulation). */
  get lastTrace(): AgentTrace | null {
    const t = this.trace;
    if (!t.request && t.iterations === 0) return null;
    return { ...t, toolCalls: t.toolCalls.map((c) => ({ ...c })), approvals: t.approvals.map((a) => ({ ...a })) };
  }

  /** Most recent persisted agent tasks (ordered by createdAt desc). */
  async listTasks(limit = 50): Promise<Array<Record<string, unknown>>> {
    const findAll = this.config.db.agentTask.findAll;
    if (!findAll) {
      return [];
    }
    const rows = await findAll({
      orderBy: { createdAt: 'desc' },
    });
    return rows.slice(0, limit);
  }

  async run(opts: AgentRunOptions): Promise<{ taskId: string; response: string; status: AgentStatus }> {
    this.recentFailures = [];
    this.trace = {
      request: opts.goal,
      plan: null,
      toolCalls: [],
      approvals: [],
      changeSets: [],
      iterations: 0,
      status: 'THINKING',
    };

    const taskId = randomUUID();
    await this.events.emit({ type: 'agent.started' });
    this.memory.set('TASK', 'goal', opts.goal);

    // Step 0: long-term memory + knowledge retrieval (real, respectful of limits)
    this.contextBuffer = { sources: [] };
    if (this.config.context) {
      try {
        this.contextBuffer = await this.config.context.retrieve(opts.goal, opts.userId);
      } catch (err) {
        this.contextBuffer = {
          sources: [],
          warnings: [`Context retrieval failed: ${toAgentMessage(err)}`],
        };
      }
      const tokens = this.contextBuffer.sources.reduce((acc, s) => acc + Math.ceil(s.content.length / 4), 0);
      this.trace.contextRetrieval = {
        engines: Array.from(new Set(this.contextBuffer.sources.map((s) => s.kind))),
        sources: this.contextBuffer.sources.length,
        contextTokens: tokens,
        warnings: this.contextBuffer.warnings ?? [],
      };
      await this.events
        .emit({ type: 'agent.retrieval', sources: this.contextBuffer.sources, reports: this.contextBuffer.reports, warnings: this.contextBuffer.warnings })
        .catch(() => {});
    }

    // Step 1: plan
    const plan = await this.createPlan(opts.goal, opts.sessionId, taskId);
    this.trace.plan = plan;
    await this.events.emit({ type: 'agent.plan_created', plan });
    this.memory.set('TASK', 'plan', plan);

    // Step 2: build message history
    const history = await this.loadHistory(opts.sessionId);

    const messages: AIMessage[] = [
      { role: 'system', content: this.modePrompt() },
      ...history,
      { role: 'user', content: opts.goal },
    ];

    this.trace.status = 'EXECUTING';

    while (this.trace.iterations < this.config.maxIterations) {
      this.trace.iterations += 1;
      const remaining = plan.steps.filter(
        (s) => s.description && !this.executedStep(s.description)
      );

      const planState: AgentPlanData = {
        ...plan,
        steps: remaining.length ? remaining : [],
      };

      const iterationMessages: AIMessage[] = [
        ...messages,
        { role: 'system', content: `AGENT_PLAN:${JSON.stringify(planState)}` },
        ...(this.recentFailures.length
          ? [
              {
                role: 'system' as const,
                content: `ANALYZE_FIX: The previous tool call failed. Diagnose the real cause, use tools to inspect the code, then make the smallest fix that resolves it. Never claim a fix without running the actual tool.\n${JSON.stringify(
                  this.recentFailures.slice(-3)
                )}`,
              },
            ]
          : []),
      ];

      let response: AIResponse | null = null;
      let upstreamReason: string | null = null;
      const canFallback = !this.config.demoMode && this.config.localFallback !== false;

      try {
        response = await this.config.provider.generate(iterationMessages, {
          tools: this.toolSchemas(opts.goal),
        });
      } catch (err) {
        upstreamReason = `/api/chat failed: ${toAgentMessage(err)}`;
      }

      if (
        upstreamReason ||
        (response && (response.finishReason === 'error' || (response.content && response.content.startsWith('AI Error'))))
      ) {
        const reason = upstreamReason ?? (response?.content || 'The AI provider returned an error.');
        const fallback = canFallback ? this.localFallbackResponse(plan, opts.goal, reason) : null;
        if (fallback) {
          response = fallback;
        } else {
          const stuck = this.stuckStepMessage(plan, opts.goal);
          const msg = stuck ? `${reason.slice(0, 500)}\n\nStopped: ${stuck}` : reason.slice(0, 2000);
          await this.fail(taskId, msg);
          return { taskId, response: '', status: 'FAILED' };
        }
      }

      const toolCall = response?.toolCalls?.[0];
      if (!response?.toolCalls || !toolCall) {
        // An upstream provider error is NOT a successful outcome: it must be
        // reported as a failure, never dressed up as completion. This branch is
        // reachable only when the local fallback is disabled (e.g. demoMode).
        if (response?.finishReason === 'error' || (response?.content && response.content.startsWith('AI Error'))) {
          const msg = (response.content || 'The AI provider returned an error.').slice(0, 500);
          await this.fail(taskId, msg);
          return { taskId, response: '', status: 'FAILED' };
        }
        const content = response?.content || 'Completed.';
        this.trace.status = 'COMPLETED';
        await this.events.emit({ type: 'agent.completed', response: content, taskId, iterations: this.trace.iterations });
        await this.persistTask(taskId, opts.sessionId, opts.goal, plan, 'completed');
        return { taskId, response: content, status: 'COMPLETED' };
      }

      const toolId = toolCall.function.name;
      let input: unknown = {};
      try {
        const args = toolCall.function.arguments;
        // Ollama may return arguments as an OBJECT; OpenAI returns a STRING.
        // Accept both so local models never trip the string-only path.
        if (typeof args === 'string') {
          input = JSON.parse(args || '{}');
        } else if (args && typeof args === 'object') {
          input = args;
        }
      } catch {
        input = {};
      }

      await this.events.emit({ type: 'tool.selected', tool: toolId, input });
      const traceCall: AgentTrace['toolCalls'][number] = { tool: toolId, input, approved: false };

      // Phase 76 defense-in-depth: even if a model hallucinates a tool that
      // was never offered (bad plan JSON, replayed history, adapter quirk),
      // the intent policy blocks the call at execution time. Git ops in a
      // non-GIT run are always refused here.
      const runIntent = (this.trace.intent as ChatIntent | undefined) ?? routeUserMessage(opts.goal).intent;
      if (!intentAllowsTool(runIntent, toolId)) {
        const msg = `GIT_OPERATION_BLOCKED: tool "${toolId}" is outside the scope of a ${runIntent} request.`;
        traceCall.error = msg;
        this.markStepFailed(plan, toolId);
        this.noteFailure(toolId, msg);
        await this.events.emit({ type: 'tool.failed', tool: toolId, error: msg });
        await this.logActivity(opts, toolId, {}, 'intent-blocked', false, 0);
        messages.push(
          { role: 'assistant', content: '', toolCalls: [toolCall] },
          { role: 'tool', content: `TOOL_BLOCKED_BY_INTENT: ${msg}`, toolCallId: toolCall.id, name: toolId }
        );
        continue;
      }

      // Validate input
      try {
        input = this.config.registry.validateInput(toolId, input);
      } catch (err) {
        const msg = toAgentMessage(err);
        traceCall.error = msg;
        this.markStepFailed(plan, toolId);
        this.noteFailure(toolId, msg);
        await this.events.emit({ type: 'tool.failed', tool: toolId, error: msg });
        messages.push(
          { role: 'assistant', content: '', toolCalls: [toolCall] },
          {
            role: 'tool',
            content: `TOOL_RESULT_ERROR: ${msg}`,
            toolCallId: toolCall.id,
            name: toolId,
          }
        );
        continue;
      }

      // Permission check
      const risk = this.config.permission.riskLevel(toolId);
      let approved = risk === 'SAFE';

      if (risk === 'BLOCKED') {
        const msg = `Tool ${toolId} is blocked by the permission policy.`;
        traceCall.error = msg;
        this.markStepFailed(plan, toolId);
        this.noteFailure(toolId, msg);
        await this.events.emit({ type: 'tool.failed', tool: toolId, error: msg });
        await this.logActivity(opts, toolId, input as Record<string, unknown>, 'blocked', false, 0);
        messages.push(
          { role: 'assistant', content: '', toolCalls: [toolCall] },
          { role: 'tool', content: `TOOL_BLOCKED: ${msg}`, toolCallId: toolCall.id, name: toolId }
        );
        continue;
      }

      if (risk === 'APPROVAL_REQUIRED') {
        const reason = `BY AI wants to run ${toolId}`;
        let approvalId: string;
        try {
          const record = await this.config.approval.create({
            userId: opts.userId,
            sessionId: opts.sessionId,
            toolId,
            risk,
            reason,
            input,
          });
          approvalId = record.id;
          this.trace.approvals.push({ id: record.id, tool: toolId, decision: 'pending' });
          await this.events.emit({
            type: 'approval.required',
            approvalId,
            tool: toolId,
            reason,
            risk,
            input,
          });
        } catch (err) {
          await this.fail(taskId, `Failed to create approval: ${toAgentMessage(err)}`);
          return { taskId, response: '', status: 'FAILED' };
        }

        const decision = await this.waitForDecision(approvalId, opts.userId);
        const approvalEvent = this.trace.approvals.find((a) => a.id === approvalId);
        if (approvalEvent) approvalEvent.decision = decision;

        if (decision === 'APPROVED') {
          approved = true;
          traceCall.approved = true;
          await this.events.emit({ type: 'approval.approved', approvalId, tool: toolId });
        } else {
          const msg = decision === 'REJECTED' ? 'The user rejected this action.' : 'Approval expired.';
          traceCall.error = msg;
          this.markStepFailed(plan, toolId);
          await this.events.emit({ type: 'approval.rejected', approvalId, tool: toolId });
          await this.logActivity(opts, toolId, input as Record<string, unknown>, decision.toLowerCase(), false, 0);
          messages.push(
            { role: 'assistant', content: '', toolCalls: [toolCall] },
            { role: 'tool', content: `APPROVAL_${decision}: ${msg}`, toolCallId: toolCall.id, name: toolId }
          );
          continue;
        }
      }

      // Execute
      traceCall.approved = approved;
      this.trace.toolCalls.push(traceCall);
      await this.events.emit({ type: 'tool.started', tool: toolId, input });
      const started = Date.now();
      try {
        let result: unknown;
        let mode: string | undefined;
        if (this.config.demoMode && risk !== 'SAFE') {
          result = { mode: 'DEMO', simulated: true, tool: toolId, input: redact(input) as object };
          mode = 'DEMO';
        } else {
          const ctx = {
            userId: opts.userId,
            sessionId: opts.sessionId,
            workspace: this.config.workspaceRoot,
            authorizedDirectories: [this.config.workspaceRoot],
            authorizedEnvironments: [],
          };
          result = await this.config.registry.execute(toolId, input, ctx);
        }
        traceCall.result = result;
        this.memory.set('ACTION', toolId, { result, at: new Date().toISOString() });
        this.markStepDone(plan, toolId);
        this.noteSuccess(toolId);
        this.recordChangeSet(traceCall, result);
        await this.events.emit({ type: 'tool.completed', tool: toolId, result, mode });
        await this.logActivity(opts, toolId, input as Record<string, unknown>, 'success', approved, Date.now() - started);
        messages.push(
          { role: 'assistant', content: '', toolCalls: [toolCall] },
          {
            role: 'tool',
            content: `TOOL_RESULT: ${JSON.stringify(redact(result))}`,
            toolCallId: toolCall.id,
            name: toolId,
          }
        );
      } catch (err) {
        const msg = toAgentMessage(err);
        traceCall.error = msg;
        this.noteFailure(toolId, msg);
        this.markStepFailed(plan, toolId);
        await this.events.emit({ type: 'tool.failed', tool: toolId, error: msg });
        await this.logActivity(opts, toolId, input as Record<string, unknown>, 'failed', approved, Date.now() - started);
        messages.push(
          { role: 'assistant', content: '', toolCalls: [toolCall] },
          { role: 'tool', content: `TOOL_ERROR: ${msg}`, toolCallId: toolCall.id, name: toolId }
        );
      }
    }

    const msg = `Stopped after reaching the maximum iterations limit (${this.config.maxIterations}).`;
    this.trace.status = 'FAILED';
    this.trace.error = msg;
    await this.events.emit({ type: 'agent.failed', error: msg, taskId });
    await this.persistTask(taskId, opts.sessionId, opts.goal, plan, 'failed', msg);
    return { taskId, response: '', status: 'FAILED' };
  }

  private async createPlan(goal: string, sessionId: string, taskId: string): Promise<AgentPlanData> {
    await this.events.emit({ type: 'agent.thinking', step: 'Creating a plan' });
    let plan: AgentPlanData | null = null;

    if (!this.config.demoMode) {
      try {
        const resp = await this.config.provider.generate(messagesForPlan(goal, this.buildContext()));
        plan = parsePlan(resp.content);
      } catch {
        plan = null;
      }
    }

    if (!plan) {
      plan = heuristicPlan(goal);
    }

    await this.persistTask(taskId, sessionId, goal, plan, 'running');
    return plan;
  }

  private toolSchemas(goal: string): AIToolDefinition[] {
    // Phase 76: intent-scoped tool offering. The model is only OFFERED tools
    // the classified intent permits, so it cannot plan a git checkout for a
    // study request — the offer itself is the guard. Unrestricted intents
    // (project/security/system/tool work) keep the full enabled tool set.
    const decision = routeUserMessage(goal);
    const intent = decision.intent;
    const all = this.config.registry.list().filter((t) => this.config.registry.isEnabled(t.id));
    const allowed = all.filter((t) => intentAllowsTool(intent, t.id));
    if (allowed.length !== all.length) {
      this.trace.withheldTools = all.filter((t) => !allowed.includes(t)).map((t) => t.id);
      this.trace.intent = intent;
      this.events
        .emit({ type: 'agent.intent_scoped', intent, withheld: this.trace.withheldTools })
        .catch(() => {});
    } else {
      this.trace.intent = intent;
    }
    return allowed.map((t) => ({
      type: 'function' as const,
      function: {
        name: t.id,
        description: t.description,
        parameters: t.inputSchema?.shape ? inputSchemaToJson(t.inputSchema) : API_TOOL_SCHEMA,
      },
    }));
  }

  /** The intent this run was classified as (diagnostics + policy checks). */
  get lastIntent(): ChatIntent | null {
    return (this.trace.intent as ChatIntent | undefined) ?? null;
  }

  private async waitForDecision(approvalId: string, _userId: string): Promise<'APPROVED' | 'REJECTED' | 'EXPIRED'> {
    const timeout = this.config.approvalWaitTimeoutMs ?? 5 * 60 * 1000;
    const start = Date.now();
    const pollMs = 1200;
    this.trace.status = 'WAITING_FOR_APPROVAL';

    while (Date.now() - start < timeout) {
      await sleep(pollMs);
      let record;
      try {
        record = await this.config.approval.getOrThrow(approvalId);
      } catch (err) {
        if (err instanceof ApprovalError && err.code === 'NOT_FOUND') {
          return 'REJECTED';
        }
        throw err;
      }
      if (record.status === 'APPROVED') return 'APPROVED';
      if (record.status === 'REJECTED') return 'REJECTED';
      if (record.status === 'EXPIRED') return 'EXPIRED';
      if (record.status === 'CANCELLED') return 'REJECTED';
    }
    throw new ApprovalTimeoutError('APPROVAL_TIMEOUT', 'Timed out waiting for approval.');
  }

  private async logActivity(
    opts: AgentRunOptions,
    tool: string,
    args: Record<string, unknown>,
    status: string,
    approved: boolean,
    duration: number
  ) {
    const redactedArgs = redact(args) as object;
    try {
      await this.config.db.activityLog.create({
        data: {
          userId: opts.userId,
          sessionId: opts.sessionId,
          tool,
          action: `tool.${status}`,
          args: redactedArgs,
          status,
          approved,
          duration,
        },
      });
    } catch {
      // logging must never crash the agent
    }
  }

  private async persistTask(
    taskId: string,
    sessionId: string,
    goal: string,
    plan: AgentPlanData,
    status: string,
    error?: string
  ) {
    if (this.config.demoMode) return;
    try {
      const existing = await this.config.db.agentTask.findUnique({ where: { id: taskId } });
      if (existing) {
        await this.config.db.agentTask.update({
          where: { id: taskId },
          data: { plan: plan as object, status, error, updatedAt: new Date() },
        });
      } else {
        await this.config.db.agentTask.create({
          data: { id: taskId, sessionId, goal, plan: plan as object, status, error },
        });
      }
    } catch {
      // best effort
    }
  }

  private async loadHistory(sessionId: string): Promise<AIMessage[]> {
    if (this.config.demoMode) return [];
    try {
      const rows = await this.config.db.agentMessage.findMany({
        where: { sessionId },
        orderBy: { createdAt: 'asc' },
        take: 40,
      });
      return rows.map((r) => ({
        role: r.role as AIMessage['role'],
        content: r.content,
        ...(r.toolCalls ? { toolCalls: r.toolCalls as any } : {}),
      }));
    } catch {
      return [];
    }
  }

  private buildContext(): string {
    const lines = [
      `Workspace root: ${this.config.workspaceRoot}`,
      `Demo mode: ${this.config.demoMode}`,
      `Max iterations: ${this.config.maxIterations}`,
    ];
    const project = this.config.projectContext;
    if (project) lines.push(`\nPROJECT (auto-scanned from the real project files):\n${project}`);

    const sources = this.contextBuffer?.sources ?? [];
    if (sources.length) {
      lines.push('\nLONG-TERM CONTEXT (retrieved from BY AI knowledge + memory):');
      for (const s of sources) {
        const conf = s.confidence ? ` [confidence: ${s.confidence}]` : '';
        const createdAt = s.createdAt ? ` (from ${s.createdAt.slice(0, 10)})` : '';
        lines.push(`\n[${s.kind.toUpperCase()}] ${s.name}${conf}${createdAt}`);
        lines.push('```');
        lines.push(s.content.slice(0, 4000));
        lines.push('```');
      }
      if (this.contextBuffer.warnings?.length) {
        lines.push('\nCONTEXT WARNINGS:');
        for (const w of this.contextBuffer.warnings) lines.push(`- ${w}`);
      }
    }

    const decisions = this.memory.forCategory('DECISION');
    if (decisions.length) {
      lines.push('\nSession decisions:');
      for (const d of decisions) lines.push(`- ${d.key}: ${JSON.stringify(d.value)}`);
    }
    return lines.join('\n');
  }

  private modePrompt(): string {
    const mode = this.config.mode ?? 'GENERAL';
    const directives: Record<AgentMode, string> = {
      GENERAL: 'You are a versatile engineering assistant inside the BY AI LAB workspace. Prefer safe, verifiable actions.',
      DEVELOPER:
        'You are BY AI in DEVELOPER mode. Baseline first (git status/diff and recent test state), understand the project, make minimal targeted changes, run the relevant test/build to verify, then summarize what changed and how it was verified.',
      DEBUGGER:
        'You are BY AI in DEBUGGER mode. Reproduce the failure with real commands, read the failing test/route/service/config before concluding, form a hypothesis, fix minimally, and re-run to confirm the fix.',
      RESEARCHER:
        'You are BY AI in RESEARCHER mode. Inspect the project and the real workspace; answer with concrete file paths and exact commands you actually ran. Do not invent findings.',
      SECURITY:
        'You are BY AI in SECURITY mode. Analyze the workspace for real risk (secrets, unsafe paths, network usage). Report real findings with file paths; never expose a secret value.',
    };
    return `${SYSTEM_PROMPT}\n\nMODE:${mode}\n${directives[mode]}\n\nUse the provided tools. Never simulate a tool result — run the real tool.`;
  }

  private executedStep(description: string): boolean {
    return this.memory.get('STEP', 'executed:' + description) === true;
  }

  private markStepDone(plan: AgentPlanData, toolId: string) {
    const step = plan.steps.find((s) => s.tool === toolId && !this.executedStep(s.description));
    if (step) this.memory.set('STEP', 'executed:' + step.description, true);
  }

  private markStepFailed(plan: AgentPlanData, toolId: string) {
    const step = plan.steps.find((s) => s.tool === toolId && !this.executedStep(s.description));
    if (step) this.memory.set('STEP', 'failed:' + step.description, true);
  }

  private stepIsSettled(description: string): boolean {
    return this.executedStep(description) || this.memory.get('STEP', 'failed:' + description) === true;
  }

  /**
   * Offline last-resort. When the live model is unreachable (no credits / network
   * error) the existing plan is stepped deterministically through the REAL tools,
   * approvals and path security. Never fabricates runs: if the next plan step has
   * no safe deterministic arguments this returns null and the run fails with a
   * clear reason instead of guessing.
   */
  private localFallbackResponse(plan: AgentPlanData, goal: string, reason: string): AIResponse | null {
    const call = buildLocalToolCall(plan, goal, (d) => this.stepIsSettled(d));
    if (call) {
      this.trace.localFallback = true;
      this.trace.status = 'EXECUTING';
      this.events.emit({ type: 'agent.local_fallback', reason, tool: call.function.name }).catch(() => {});
      return { content: '', toolCalls: [call], finishReason: 'tool_calls' };
    }

    if (stuckLocalStep(plan, goal, (d) => this.stepIsSettled(d))) return null;

    const isDone = (d: string) => this.executedStep(d);
    const isFailed = (d: string) => this.memory.get('STEP', 'failed:' + d) === true;
    return {
      content: `Local plan finished (offline deterministic execution — real tools only):\n${summarizeLocalPlan(
        plan,
        isDone,
        isFailed
      )}\nStart an interactive run with a funded AI provider for richer reasoning.`,
      finishReason: 'stop',
    };
  }

  private stuckStepMessage(plan: AgentPlanData, goal: string): string | null {
    const stuck = stuckLocalStep(plan, goal, (d) => this.stepIsSettled(d));
    if (!stuck) return null;
    return stuck.tool
      ? `Plan step "${stuck.description}" (${stuck.tool}) cannot continue locally: no safe deterministic arguments exist for it. Add provider credits or run this action manually.`
      : `Plan step "${stuck.description}" has no executable tool and needs a live AI model to reason. Connect a funded provider or run it manually.`;
  }

  private recordChangeSet(
    call: { tool: string },
    result: unknown
  ): void {
    if (call.tool !== 'filesystem.write') return;
    if (typeof result !== 'object' || result === null) return;
    const r = result as Record<string, unknown>;
    const path = typeof r.path === 'string' ? r.path : '';
    const created = r.created === true;
    const diff = typeof r.diff === 'string' ? r.diff : null;
    this.trace.changeSets.push({ path, created, diff: diff ?? '(no diff recorded)' });
    this.events.emit({ type: 'change_set', path, created, diff: diff ?? '' }).catch(() => {});
  }

  private noteFailure(tool: string, error: string): void {
    const attempt = this.trace.iterations;
    this.recentFailures.push({ tool, error, attempt });
    this.trace.status = 'FIXING';
    this.events.emit({ type: 'agent.fixing', tool, error }).catch(() => {});
  }

  private noteSuccess(tool: string): void {
    const failedBefore = this.recentFailures.findIndex((f) => f.tool === tool);
    if (failedBefore !== -1) {
      this.recentFailures.splice(failedBefore, 1);
      this.events.emit({ type: 'agent.fixed', tool }).catch(() => {});
    }
    this.trace.status = 'EXECUTING';
  }

  private async fail(taskId: string, error: string) {
    this.trace.status = 'FAILED';
    this.trace.error = error;
    await this.events.emit({ type: 'agent.failed', error, taskId });
    await this.events.emit({ type: 'agent.trace', trace: this.trace });
  }
}

function sleep(ms: number) {
  return new Promise((res) => setTimeout(res, ms));
}

function inputSchemaToJson(schema: any): any {
  const shape: Record<string, any> = schema.shape ?? {};
  const properties: Record<string, any> = {};
  const required: string[] = [];
  for (const [key, field] of Object.entries(shape)) {
    properties[key] = field._def?.typeName?.includes('Optional') ? { type: inferType(field) } : { type: inferType(field) };
    if (!field._def?.typeName?.includes('Optional') && !field._def?.default) {
      required.push(key);
    }
  }
  return { type: 'object', properties, ...(required.length ? { required } : {}) };
}

function inferType(field: any): string {
  const name = field._def?.typeName ?? '';
  if (name.includes('Number') || name.includes('ZodNumber')) return 'number';
  if (name.includes('Boolean')) return 'boolean';
  if (name.includes('Array')) return 'array';
  return 'string';
}

export class AgentErrorHandler {
  static describe(err: unknown): { message: string; retriable: boolean } {
    if (err instanceof CommandError) {
      return { message: err.message, retriable: err.code === 'COMMAND_TIMEOUT' };
    }
    if (err instanceof PermissionError) {
      return { message: err.message, retriable: false };
    }
    if (err instanceof ApprovalTimeoutError) {
      return { message: err.message, retriable: true };
    }
    if (err instanceof AgentError) {
      return { message: err.message, retriable: false };
    }
    if (err instanceof Error) {
      return { message: err.message, retriable: true };
    }
    return { message: String(err), retriable: false };
  }
}