import { AIProvider, AIMessage, AIGenerateOptions, AIResponse, AIStreamEvent } from './types';

const DEFAULT_GENERATE_TIMEOUT_MS = 120_000;

/**
 * Merges the caller's AbortSignal with a hard deadline so an unreachable
 * provider can never hang the request.
 */
function withDeadline(
  external: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; dispose: () => void; timedOut: () => boolean } {
  const controller = new AbortController();
  let didTimeout = false;
  const onAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onAbort, { once: true });
  }
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          didTimeout = true;
          controller.abort();
        }, timeoutMs)
      : null;
  if (timer && typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
    (timer as unknown as { unref: () => void }).unref();
  }
  return {
    signal: controller.signal,
    timedOut: () => didTimeout,
    dispose: () => {
      if (timer) clearTimeout(timer);
      if (external) external.removeEventListener('abort', onAbort);
    },
  };
}

export class OpenAICompatibleProvider implements AIProvider {
  constructor(
    private config: {
      apiKey: string;
      baseUrl: string;
      model: string;
      embeddingModel?: string;
    }
  ) {}

  readonly providerName = 'openai-compatible';

  get activeModel(): string {
    return this.config.model;
  }

  async generate(messages: AIMessage[], options?: AIGenerateOptions): Promise<AIResponse> {
    if (!this.config.apiKey) {
      return {
        content: 'DEMO MODE: AI not configured. Set AI_API_KEY in environment.',
        finishReason: 'stop',
      };
    }

    const model = options?.model || this.config.model;
    const body = {
      model,
      messages,
      temperature: options?.temperature ?? 0.7,
      max_tokens: options?.maxTokens,
      tools: options?.tools,
      tool_choice: options?.toolChoice,
      stream: false,
    };

    const timeoutMs = options?.timeoutMs ?? DEFAULT_GENERATE_TIMEOUT_MS;
    const deadline = withDeadline(options?.signal, timeoutMs);
    try {
      const response = await fetch(`${this.config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: deadline.signal,
      });

      if (!response.ok) {
        const error = await response.text();
        return {
          content: `AI Error: ${error}`,
          finishReason: 'error',
        };
      }

      const data = (await response.json()) as {
        choices?: Array<{
          message?: { content?: string; tool_calls?: AIResponse['toolCalls'] };
          finish_reason?: string;
        }>;
        usage?: AIResponse['usage'];
      };
      const choice = data.choices?.[0];
      const content = choice?.message?.content || '';
      if (options?.onDelta && content) {
        try {
          options.onDelta(content);
        } catch {
          /* a UI callback must never break generation */
        }
      }

      return {
        content,
        toolCalls: choice?.message?.tool_calls,
        usage: data.usage,
        finishReason: choice?.finish_reason,
      };
    } catch (error) {
      const message = deadline.timedOut()
        ? `AI Error: request exceeded ${timeoutMs}ms and was cancelled.`
        : error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
          ? 'AI Error: request was cancelled.'
          : `AI Error: ${error instanceof Error ? error.message : String(error)}`;
      return {
        content: message,
        finishReason: 'error',
      };
    } finally {
      deadline.dispose();
    }
  }

  async *stream(messages: AIMessage[], options?: AIGenerateOptions): AsyncIterable<AIStreamEvent> {
    if (!this.config.apiKey) {
      yield { type: 'text', content: 'DEMO MODE: AI not configured. Set AI_API_KEY.' };
      yield { type: 'done' };
      return;
    }

    const model = options?.model || this.config.model;
    const body = {
      model,
      messages,
      temperature: options?.temperature ?? 0.7,
      max_tokens: options?.maxTokens,
      tools: options?.tools,
      tool_choice: options?.toolChoice,
      stream: true,
    };

    const timeoutMs = options?.timeoutMs ?? DEFAULT_GENERATE_TIMEOUT_MS;
    const deadline = withDeadline(options?.signal, timeoutMs);
    let buffer = '';
    try {
      const response = await fetch(`${this.config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: deadline.signal,
      });

      if (!response.ok) {
        const error = await response.text();
        yield { type: 'error', content: `AI Error: ${error}` };
        yield { type: 'done' };
        return;
      }

      const reader = response.body?.getReader();
      const decoder = new TextDecoder();

      if (!reader) {
        yield { type: 'done' };
        return;
      }

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const data = line.slice(6);
            if (data === '[DONE]') {
              yield { type: 'done' };
              return;
            }
            try {
              const parsed = JSON.parse(data);
              const delta = parsed.choices?.[0]?.delta;
              if (delta?.content) {
                yield { type: 'text', content: delta.content };
                options?.onDelta?.(delta.content);
              }
              if (delta?.tool_calls?.[0]) {
                yield { type: 'tool_call', toolCall: delta.tool_calls[0] };
              }
            } catch (e) {
              // skip partial SSE frame
            }
          }
        }
      }
      yield { type: 'done' };
    } catch (error) {
      const message = deadline.timedOut()
        ? `Request exceeded ${timeoutMs}ms and was cancelled.`
        : error instanceof Error && error.name === 'AbortError'
          ? 'Request was cancelled.'
          : error instanceof Error
            ? error.message
            : 'Unknown error';
      yield { type: 'error', content: message };
      yield { type: 'done' };
    } finally {
      deadline.dispose();
    }
  }

  /**
   * Use an embeddings endpoint. When there is no embedding model or API key
   * (or the request fails) we return an EMPTY array — never a zero-filled
   * vector. A zero vector is indistinguishable from a successful embedding
   * and silently fabricates vector readiness; an empty array lets callers
   * fall back to keyword search honestly.
   */
  get embeddingsConfigured(): boolean {
    return Boolean(this.config.embeddingModel && this.config.apiKey);
  }

  async embed(text: string, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<number[]> {
    if (!this.embeddingsConfigured) return [];
    const timeoutMs = options?.timeoutMs ?? 30_000;
    const deadline = withDeadline(options?.signal, timeoutMs);
    try {
      const response = await fetch(`${this.config.baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify({ model: this.config.embeddingModel, input: text }),
        signal: deadline.signal,
      });
      if (response.ok) {
        const data = (await response.json()) as { data?: Array<{ embedding?: unknown }> };
        const vec = data?.data?.[0]?.embedding;
        return Array.isArray(vec) && vec.length > 0 ? (vec as number[]) : [];
      }
    } catch {
      // network/provider failure — degrade to keyword search honestly
    } finally {
      deadline.dispose();
    }
    return [];
  }
}