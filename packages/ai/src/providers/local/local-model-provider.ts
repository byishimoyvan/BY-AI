import http from 'http';
import { AIProvider, AIMessage, AIGenerateOptions, AIResponse, AIStreamEvent } from '../../types';

export interface OllamaInfo {
  /** A local Ollama-compatible server answered /api/tags. */
  running: boolean;
  baseUrl: string;
  models: string[];
  version?: string;
  detail: string;
}

export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';

/** Default deadline for a non-streaming generation. */
const DEFAULT_GENERATE_TIMEOUT_MS = 120_000;
/** Default deadline for the first streamed token. */
const DEFAULT_FIRST_TOKEN_TIMEOUT_MS = 30_000;

const NOT_RUNNING: (baseUrl: string, detail: string) => OllamaInfo = (baseUrl, detail) => ({
  running: false,
  baseUrl,
  models: [],
  detail,
});

/**
 * Combines the caller's signal with a timer into one signal, and reports which
 * deadline fired so the caller can distinguish TIMEOUT from CANCELLED.
 */
function withDeadline(
  external: AbortSignal | undefined,
  timeoutMs: number,
  what: string
): { signal: AbortSignal; dispose: () => void; timedOut: () => boolean } {
  const controller = new AbortController();
  let didTimeout = false;

  const onExternalAbort = () => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', onExternalAbort, { once: true });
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
      if (external) external.removeEventListener('abort', onExternalAbort);
    },
  };
}

function describeAbort(err: unknown, timedOut: boolean, timeoutMs: number, what: string): string {
  if (timedOut) return `LOCAL MODEL TIMEOUT: ${what} exceeded ${timeoutMs}ms`;
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
    return `LOCAL MODEL CANCELLED: ${what} was cancelled.`;
  }
  return `LOCAL MODEL ERROR: ${err instanceof Error ? err.message : String(err)}`;
}

/**
 * REAL probe of a local Ollama-compatible server (Ollama, LM Studio, or
 * llama.cpp's server build all speak this contract). Nothing is assumed: if
 * nothing answers on the loopback port we report NOT RUNNING rather than
 * pretending a local model exists.
 */
export function detectOllama(
  baseUrl: string = process.env.AI_OLLAMA_URL ?? DEFAULT_OLLAMA_BASE_URL,
  timeoutMs = 2_500
): Promise<OllamaInfo> {
  return new Promise((resolve) => {
    let url: URL;
    try {
      url = new URL('/api/tags', baseUrl);
    } catch {
      resolve(NOT_RUNNING(baseUrl, `Invalid AI_OLLAMA_URL: ${baseUrl}`));
      return;
    }

    const req = http.get(
      { hostname: url.hostname, port: url.port, path: url.pathname, timeout: timeoutMs },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          raw += c;
        });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            resolve(NOT_RUNNING(baseUrl, `Local model server answered HTTP ${res.statusCode}`));
            return;
          }
          try {
            const data = JSON.parse(raw) as {
              models?: Array<{ name?: string; model?: string }>;
              version?: string;
            };
            const models = (data.models ?? [])
              .map((m) => m.name ?? m.model)
              .filter((n): n is string => typeof n === 'string' && n.length > 0);
            resolve({
              running: true,
              baseUrl,
              models,
              version: typeof data.version === 'string' ? data.version : undefined,
              detail: models.length
                ? `Local model server ready with ${models.length} model(s): ${models.join(', ')}`
                : 'Local model server is running but has NO model pulled (run: ollama pull llama3.2)',
            });
          } catch {
            resolve(NOT_RUNNING(baseUrl, 'Local model server returned an unreadable response'));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      resolve(
        NOT_RUNNING(
          baseUrl,
          'No local model server on this address. Install Ollama (https://ollama.com) and run: ollama serve'
        )
      );
    });
    req.on('error', (e: NodeJS.ErrnoException) => {
      resolve(NOT_RUNNING(baseUrl, `No local model server reachable (${e.code ?? e.message})`));
    });
  });
}

/**
 * LocalModelProvider — a REAL language model running on this machine.
 *
 * It speaks the Ollama chat contract, so the same adapter serves Ollama,
 * LM Studio and llama.cpp's server. Inference happens on loopback: no API key,
 * no credits, no outbound traffic. It is only ever selected when the probe
 * above proved a server AND a model are present, so BY AI never claims a local
 * model that is not actually there.
 */
export class LocalModelProvider implements AIProvider {
  constructor(
    private config: {
      baseUrl: string;
      model: string;
      embeddingModel?: string;
    }
  ) {}

  readonly providerName = 'ollama';

  get activeModel(): string {
    return this.config.model;
  }

  private endpoint(path: string): string {
    return `${this.config.baseUrl.replace(/\/+$/, '')}${path}`;
  }

  /**
   * Ollama message shape: images ride alongside content as base64 strings.
   * Images are only forwarded when present, so a plain chat request is byte
   * identical to before this feature existed.
   */
  private toOllamaMessage(m: AIMessage): { role: string; content: string; images?: string[] } {
    const out: { role: string; content: string; images?: string[] } = { role: m.role, content: m.content };
    const images = (m.images ?? []).filter((img) => typeof img === 'string' && img.length > 0);
    if (images.length > 0) out.images = images;
    return out;
  }

  async generate(messages: AIMessage[], options?: AIGenerateOptions): Promise<AIResponse> {
    const body: Record<string, unknown> = {
      model: options?.model || this.config.model,
      messages: messages.map((m) => this.toOllamaMessage(m)),
      stream: false,
    };
    if (typeof options?.temperature === 'number') body.options = { temperature: options.temperature };
    if (typeof options?.maxTokens === 'number') body.options = { ...(body.options as object), num_predict: options.maxTokens };
    if (options?.tools?.length) {
      body.tools = options.tools.map((t) => ({
        type: 'function',
        function: { name: t.function.name, description: t.function.description, parameters: t.function.parameters },
      }));
    }

    const timeoutMs = options?.timeoutMs ?? DEFAULT_GENERATE_TIMEOUT_MS;
    const deadline = withDeadline(options?.signal, timeoutMs, 'generation');
    try {
      const res = await fetch(this.endpoint('/api/chat'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: deadline.signal,
      });
      if (!res.ok) {
        const err = (await res.text()).slice(0, 600);
        return { content: `LOCAL MODEL ERROR: HTTP ${res.status} ${err}`, finishReason: 'error' };
      }
      const data = (await res.json()) as {
        message?: { content?: string; tool_calls?: AIResponse['toolCalls'] };
        done_reason?: string;
        prompt_eval_count?: number;
        eval_count?: number;
        eval_duration?: number;
      };
      const content = data.message?.content ?? '';
      // A caller that supplied onDelta gets one final chunk, so a non-streaming
      // request can still populate a live bubble.
      if (options?.onDelta && content) {
        try {
          options.onDelta(content);
        } catch {
          /* a UI callback must never break generation */
        }
      }
      return {
        content,
        toolCalls: data.message?.tool_calls,
        finishReason: data.done_reason,
        usage: {
          promptTokens: data.prompt_eval_count,
          completionTokens: data.eval_count,
          totalTokens: (data.prompt_eval_count ?? 0) + (data.eval_count ?? 0),
        },
      };
    } catch (e) {
      return {
        content: describeAbort(e, deadline.timedOut(), timeoutMs, 'generation'),
        finishReason: 'error',
      };
    } finally {
      deadline.dispose();
    }
  }

  async *stream(messages: AIMessage[], options?: AIGenerateOptions): AsyncIterable<AIStreamEvent> {
    const body: Record<string, unknown> = {
      model: options?.model || this.config.model,
      messages: messages.map((m) => this.toOllamaMessage(m)),
      stream: true,
    };
    if (typeof options?.temperature === 'number') body.options = { temperature: options.temperature };
    if (typeof options?.maxTokens === 'number') body.options = { ...(body.options as object), num_predict: options.maxTokens };
    if (options?.tools?.length) {
      body.tools = options.tools.map((t) => ({
        type: 'function',
        function: { name: t.function.name, description: t.function.description, parameters: t.function.parameters },
      }));
    }

    const timeoutMs = options?.timeoutMs ?? DEFAULT_GENERATE_TIMEOUT_MS;
    const deadline = withDeadline(options?.signal, timeoutMs, 'generation');
    try {
      const res = await fetch(this.endpoint('/api/chat'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: deadline.signal,
      });
      if (!res.ok) {
        yield { type: 'error', content: `LOCAL MODEL ERROR: HTTP ${res.status} ${(await res.text()).slice(0, 400)}` };
        yield { type: 'done' };
        return;
      }
      const reader = res.body?.getReader();
      if (!reader) {
        yield { type: 'done' };
        return;
      }
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        // Ollama streams newline-delimited JSON.
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const parsed = JSON.parse(trimmed) as {
              message?: { content?: string; tool_calls?: AIResponse['toolCalls'] };
              done?: boolean;
            };
            if (parsed.message?.content) {
              yield { type: 'text', content: parsed.message.content };
              options?.onDelta?.(parsed.message.content);
            }
            const call = parsed.message?.tool_calls?.[0];
            if (call) yield { type: 'tool_call', toolCall: call };
            if (parsed.done) {
              yield { type: 'done' };
              return;
            }
          } catch {
            // ignore partial/blank lines
          }
        }
      }
      yield { type: 'done' };
    } catch (e) {
      yield { type: 'error', content: describeAbort(e, deadline.timedOut(), timeoutMs, 'generation') };
      yield { type: 'done' };
    } finally {
      deadline.dispose();
    }
  }

  /**
   * Embeddings come from the same local server when an embedding model is
   * configured. If it is not (or the call fails) we return an EMPTY array so
   * callers degrade to keyword search — never a fabricated vector.
   */
  get embeddingsConfigured(): boolean {
    return Boolean(this.config.embeddingModel);
  }

  async embed(text: string, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<number[]> {
    if (!this.config.embeddingModel) return [];
    const timeoutMs = options?.timeoutMs ?? 30_000;
    const deadline = withDeadline(options?.signal, timeoutMs, 'embedding');
    try {
      const res = await fetch(this.endpoint('/api/embeddings'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: this.config.embeddingModel, prompt: text }),
        signal: deadline.signal,
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { embedding?: number[] };
      return Array.isArray(data.embedding) && data.embedding.length > 0 ? data.embedding : [];
    } catch {
      return [];
    } finally {
      deadline.dispose();
    }
  }
}
