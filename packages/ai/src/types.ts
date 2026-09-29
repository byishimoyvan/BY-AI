export interface AIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: AIToolCall[];
  toolCallId?: string;
  name?: string;
  /**
   * Images attached to this message (base64 data WITHOUT the data: prefix).
   * Only vision-capable providers/models accept them; others must refuse
   * explicitly rather than silently dropping the image.
   */
  images?: string[];
}

export interface AIToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface AIToolResult {
  toolCallId: string;
  name: string;
  content: string;
  isError?: boolean;
}

export interface AIToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: any;
  };
}

export interface AIStreamEvent {
  type: 'text' | 'tool_call' | 'thinking' | 'error' | 'done';
  content?: string;
  toolCall?: AIToolCall;
}

export interface AIProvider {
  generate(messages: AIMessage[], options?: AIGenerateOptions): Promise<AIResponse>;
  stream(messages: AIMessage[], options?: AIGenerateOptions): AsyncIterable<AIStreamEvent>;
  embed(text: string, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<number[]>;
  /** Whether embeddings can actually be produced (model + key configured). */
  embeddingsConfigured?: boolean;
  /** Stable provider name for diagnostics, e.g. "ollama". */
  readonly providerName?: string;
  /** The model this provider will actually call, for diagnostics. */
  readonly activeModel?: string;
}

export interface AIGenerateOptions {
  temperature?: number;
  maxTokens?: number;
  tools?: AIToolDefinition[];
  toolChoice?: 'auto' | 'none' | 'required' | any;
  model?: string;
  stream?: boolean;
  /**
   * Hard deadline for this call. Without it a hung model server would hang the
   * request forever, which is the single worst failure mode in the app.
   */
  timeoutMs?: number;
  /** Real cancellation. Aborting it aborts the underlying HTTP request. */
  signal?: AbortSignal;
  /** Called on every text chunk. Lets a non-streaming call still feed the UI. */
  onDelta?: (chunk: string) => void;
}

export interface AIResponse {
  content: string;
  toolCalls?: AIToolCall[];
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
  finishReason?: string;
}
