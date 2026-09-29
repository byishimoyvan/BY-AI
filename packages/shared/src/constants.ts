export const AGENT_ITERATIONS_MAX_DEFAULT = 5;
export const TERMINAL_TIMEOUT_DEFAULT = 120000;
export const STREAM_EVENT_TYPES = {
  MESSAGE_START: 'message_start',
  MESSAGE_DELTA: 'message_delta',
  TOOL_START: 'tool_start',
  TOOL_PROGRESS: 'tool_progress',
  APPROVAL_REQUIRED: 'approval_required',
  TOOL_RESULT: 'tool_result',
  MESSAGE_COMPLETE: 'message_complete',
  ERROR: 'error',
} as const;
