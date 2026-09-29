import { AgentTask, AgentStep } from '@by-ai-lab/shared';

export type AgentStatus =
  | 'IDLE'
  | 'THINKING'
  | 'PLANNING'
  | 'EXECUTING'
  | 'FIXING'
  | 'WAITING_FOR_APPROVAL'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export interface AgentRunOptions {
  userId: string;
  sessionId: string;
  goal: string;
  maxIterations: number;
  approvalWaitTimeoutMs?: number;
}

export interface AgentContext {
  sessionId: string;
  userId: string;
  workspaceRoot: string;
  cwd: string;
  projectName?: string;
  env: Record<string, string>;
}

export interface AgentExecutionContext extends AgentRunOptions {
  plan?: AgentPlanData;
  previousActions: Array<{
    toolId: string;
    success: boolean;
    error?: string;
  }>;
}

export interface AgentPlanData {
  reasoning: string;
  steps: Array<{
    description: string;
    tool: string | null;
    dependencies: string[];
  }>;
}

export interface AgentContextSource {
  kind: 'memory' | 'knowledge' | 'project';
  name: string;
  content: string;
  confidence?: 'HIGH' | 'MEDIUM' | 'LOW';
  createdAt?: string;
}

export interface AgentRetrievalContext {
  sources: AgentContextSource[];
  reports?: { engine: string; detail: string }[];
  warnings?: string[];
}

export type AgentEvent =
  | { type: 'agent.started' }
  | { type: 'agent.thinking'; step?: string }
  | { type: 'agent.plan_created'; plan: AgentPlanData }
  | { type: 'agent.local_fallback'; reason: string; tool: string }
  | { type: 'agent.retrieval'; sources: AgentContextSource[]; reports?: { engine: string; detail: string }[]; warnings?: string[] }
  | { type: 'tool.selected'; tool: string; input: unknown }
  | { type: 'agent.intent_scoped'; intent: string; withheld: string[] }
  | { type: 'tool.started'; tool: string; input: unknown }
  | { type: 'tool.progress'; tool: string; message: string }
  | { type: 'agent.fixing'; tool: string; error: string }
  | { type: 'agent.fixed'; tool: string }
  | { type: 'approval.required'; approvalId: string; tool: string; reason: string; risk: string; input: unknown }
  | { type: 'approval.approved'; approvalId: string; tool: string }
  | { type: 'approval.rejected'; approvalId: string; tool: string }
  | { type: 'tool.completed'; tool: string; result: unknown; mode?: string }
  | { type: 'tool.failed'; tool: string; error: string }
  | { type: 'message.delta'; content: string }
  | { type: 'agent.completed'; response: string; taskId: string; iterations: number }
  | { type: 'agent.failed'; error: string; taskId: string }
  | { type: 'agent.trace'; trace: AgentTrace }
  | { type: 'change_set'; path: string; created: boolean; diff: string };

export interface AgentTrace {
  request: string;
  plan: AgentPlanData | null;
  toolCalls: Array<{ tool: string; input: unknown; result?: unknown; error?: string; approved: boolean }>;
  approvals: Array<{ id: string; tool: string; decision: string }>;
  changeSets: Array<{ path: string; created: boolean; diff: string }>;
  contextRetrieval?: {
    engines: string[];
    sources: number;
    contextTokens: number;
    warnings: string[];
  };
  iterations: number;
  status: AgentStatus;
  error?: string;
  localFallback?: boolean;
  /** Phase 76: intent classification for this run (diagnostics/policy). */
  intent?: string;
  /** Tools the intent policy withheld from the model for this run. */
  withheldTools?: string[];
}

export function convertSharedTask(task: AgentTask, steps: AgentStep[] = []): AgentTask {
  return { ...task, steps: task.steps.length ? task.steps : steps };
}