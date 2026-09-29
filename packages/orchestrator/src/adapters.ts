import type { GenerationResult } from './types';

/**
 * One standard interface every model integration follows. BY AI is not welded
 * to Ollama: any provider implementing this interface (another local server, an
 * explicitly-configured remote) plugs into the orchestrator unchanged. The
 * default, and the only auto-used one, is the local Ollama adapter.
 */
export interface AdapterGenerateOptions {
  model: string;
  system: string;
  user: string;
  images?: string[];
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Streaming backpressure for the UI (never used to expose internal flows). */
  onDelta?: (chunk: string) => void;
}

export interface ModelAdapter {
  readonly providerName: string;
  generate(opts: AdapterGenerateOptions): Promise<GenerationResult>;
  stream(opts: AdapterGenerateOptions): AsyncIterable<string>;
  embed(model: string, text: string, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<number[]>;
  healthCheck(model?: string): Promise<{ ok: boolean; latencyMs: number }>;
  /** Best-effort Ollama keep_alive:0 unload. Never touches an active request. */
  unload(model: string): Promise<boolean>;
  isLocal: boolean;
}

/**
 * Ollama adapter. Straight HTTP over the local Ollama API (no SDK): chat for
 * generation, embeddings endpoint, /api/tags for discovery heath, and a
 * keep_alive=0 generate to unload a model. Errors map to $GenerationResult and
 * honour AbortSignal + timeoutMs.
 */
export class OllamaAdapter implements ModelAdapter {
  readonly providerName = 'ollama';
  readonly isLocal = true;

  constructor(private baseUrl: string) {}

  private url(path: string): string {
    return `${this.baseUrl.replace(/\/$/, '')}${path}`;
  }

  async generate(opts: AdapterGenerateOptions): Promise<GenerationResult> {
    const timeoutMs = opts.timeoutMs ?? 120_000;
    const t0 = performance.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort();
      else opts.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    try {
      const messages = [
        { role: 'system', content: opts.system },
        { role: 'user', content: opts.user, images: opts.images?.length ? opts.images : undefined },
      ];
      const res = await fetch(this.url('/api/chat'), {
        method: 'POST',
        signal: controller.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: opts.model, messages, stream: false, options: { num_predict: 2048 } }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        return { model: opts.model, text: '', timeMs: elapsed(t0), error: `Ollama HTTP ${res.status}: ${body.slice(0, 300)}` };
      }
      const data = (await res.json()) as { message?: { content?: string }; done?: boolean; error?: string };
      if (data.error) return { model: opts.model, text: '', timeMs: elapsed(t0), error: data.error };
      return { model: opts.model, text: (data.message?.content ?? '').trim(), timeMs: elapsed(t0) };
    } catch (err) {
      const cancelled = isAbort(err);
      return {
        model: opts.model,
        text: '',
        timeMs: elapsed(t0),
        cancelled,
        timedOut: !cancelled,
        error: cancelled ? 'cancelled' : err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  async *stream(opts: AdapterGenerateOptions): AsyncIterable<string> {
    const timeoutMs = opts.timeoutMs ?? 120_000;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort();
      else opts.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    try {
      const messages = [
        { role: 'system', content: opts.system },
        { role: 'user', content: opts.user, images: opts.images?.length ? opts.images : undefined },
      ];
      const res = await fetch(this.url('/api/chat'), {
        method: 'POST',
        signal: controller.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: opts.model, messages, stream: true, options: { num_predict: 2048 } }),
      });
      if (!res.ok || !res.body) throw new Error(`Ollama HTTP ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 1);
          if (!line.trim()) continue;
          try {
            const chunk = JSON.parse(line) as { message?: { content?: string }; error?: string };
            if (chunk.error) throw new Error(chunk.error);
            const text = chunk.message?.content ?? '';
            if (text) {
              opts.onDelta?.(text);
              yield text;
            }
          } catch (err) {
            if (err instanceof Error && err.message !== 'stream ended') throw err;
          }
        }
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  async embed(model: string, text: string, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<number[]> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), opts?.timeoutMs ?? 30_000);
    try {
      if (opts?.signal?.aborted) controller.abort();
      const res = await fetch(this.url('/api/embeddings'), {
        method: 'POST',
        signal: controller.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, prompt: text }),
      });
      if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
      const data = (await res.json()) as { embedding?: number[] };
      return data.embedding ?? [];
    } finally {
      clearTimeout(timeout);
    }
  }

  async healthCheck(_model?: string): Promise<{ ok: boolean; latencyMs: number }> {
    const t0 = performance.now();
    try {
      const res = await fetch(this.url('/api/tags'), { method: 'GET', signal: AbortSignal.timeout(5000) });
      return { ok: res.ok, latencyMs: elapsed(t0) };
    } catch {
      return { ok: false, latencyMs: elapsed(t0) };
    }
  }

  async unload(model: string): Promise<boolean> {
    try {
      const res = await fetch(this.url('/api/generate'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, prompt: '', keep_alive: 0 }),
        signal: AbortSignal.timeout(15_000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}

function elapsed(t0: number): number {
  return Math.round((performance.now() - t0) * 100) / 100;
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || /abort/i.test(err.message));
}