export interface AgentTask {
  id: string;
  sessionId: string;
  goal: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  plan?: AgentPlan;
  currentStep?: AgentStep;
  steps: AgentStep[];
  createdAt: Date;
  updatedAt: Date;
  error?: string;
}

export interface AgentPlan {
  id: string;
  taskId: string;
  steps: AgentStep[];
  reasoning: string;
}

export interface AgentStep {
  id: string;
  planId?: string;
  taskId: string;
  description: string;
  toolCalls?: ToolCall[];
  status: 'pending' | 'in_progress' | 'completed' | 'failed' | 'skipped';
  result?: any;
  error?: string;
  dependencies?: string[];
}

export interface ToolCall {
  id: string;
  toolId: string;
  input: Record<string, any>;
}

export interface ToolResult {
  callId: string;
  success: boolean;
  output?: any;
  error?: string;
}

export interface PermissionRequest {
  id: string;
  sessionId: string;
  toolId: string;
  input: Record<string, any>;
  risk: 'SAFE' | 'APPROVAL_REQUIRED' | 'BLOCKED';
  reason: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  expiresAt?: Date;
}

export interface Approval {
  id: string;
  requestId: string;
  userId: string;
  action: 'approve' | 'deny';
  reason?: string;
  approvedAt: Date;
}

export interface ExecutionEvent {
  id: string;
  sessionId: string;
  type: string;
  data: any;
  timestamp: Date;
}

export interface AgentSession {
  id: string;
  userId: string;
  title?: string;
  status: 'active' | 'idle' | 'completed' | 'error';
  messages: AgentMessage[];
  context: Record<string, any>;
  createdAt: Date;
  updatedAt: Date;
}

export interface AgentMessage {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  toolCalls?: ToolCall[];
  toolResults?: ToolResult[];
  createdAt: Date;
}
