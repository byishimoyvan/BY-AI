export class AgentError extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message);
    this.name = 'AgentError';
  }
}

export class UnrecoverableAgentError extends AgentError {}
export class ApprovalTimeoutError extends AgentError {}

export function toAgentMessage(err: unknown): string {
  if (err instanceof AgentError) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}