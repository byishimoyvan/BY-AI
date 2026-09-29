export type RiskLevel = 'SAFE' | 'APPROVAL_REQUIRED' | 'BLOCKED';

export interface ToolDefinition {
  id: string;
  name: string;
  description: string;
  category: string;
  risk: RiskLevel;
  requiredPermissions: string[];
  inputSchema: any;
  outputSchema: any;
  executor: (input: any, context: ToolContext) => Promise<any>;
}

export interface ToolContext {
  userId: string;
  sessionId: string;
  workspace: string;
  authorizedDirectories: string[];
  authorizedEnvironments: string[];
  abortSignal?: AbortSignal;
}

export interface ToolExecution {
  id: string;
  toolId: string;
  userId: string;
  sessionId: string;
  input: any;
  output?: any;
  error?: string;
  status: 'pending' | 'running' | 'success' | 'failed';
  approved: boolean;
  duration?: number;
  createdAt: Date;
  updatedAt: Date;
}
