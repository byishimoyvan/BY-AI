import type { AIProvider, AIMessage, AIGenerateOptions, AIResponse, AIStreamEvent } from '../../types';
import { detectFreebuff, runFreebuffOnce } from './freebuff';

/**
 * Freebuff AI engine adapter.
 *
 * Integration honesty policy: Freebuff (freebuff v0.0.194) is a TTY-first chat
 * assistant. It must be installed AND logged in (`freebuff login`) to produce
 * assistant responses, and its current stable interface is interactive chat —
 * not a documented programmatic API. This adapter therefore:
 *
 *  - detects the real binary (`freebuff --version`), never pretending it exists;
 *  - invokes it for real with the prompt piped into the session and captures
 *    whatever Freebuff prints (control codes stripped), bounded by a timeout;
 *  - surfaces Auth/not-installed/timeout errors as AI Error responses so the
 *    agent loop reports them honestly instead of faking a reply;
 *  - is NOT selected automatically unless AI_PROVIDER=freebuff is set, so the
 *    runtime never depends on Freebuff availability.
 */
export class FreebuffProvider implements AIProvider {
  constructor(
    private opts: { workspaceRoot: string; timeoutMs?: number }
  ) {}

  async generate(messages: AIMessage[], _options?: AIGenerateOptions): Promise<AIResponse> {
    const prompt = renderPrompt(messages);
    const detected = await detectFreebuff();
    if (!detected.installed) {
      return {
        content: `AI Error: Freebuff is not installed (${detected.detail}).`,
        finishReason: 'error',
      };
    }

    const run = await runFreebuffOnce(prompt, {
      cwd: this.opts.workspaceRoot,
      timeoutMs: this.opts.timeoutMs,
    });

    if (!run.ok) {
      return { content: `AI Error: ${run.error ?? 'Freebuff invocation failed.'}`, finishReason: 'error' };
    }
    return { content: run.output, finishReason: 'stop' };
  }

  async *stream(messages: AIMessage[], _options?: AIGenerateOptions): AsyncIterable<AIStreamEvent> {
    const res = await this.generate(messages);
    if (res.content) yield { type: 'text', content: res.content };
    yield { type: 'done' };
  }

  get embeddingsConfigured(): boolean {
    return false;
  }

  async embed(): Promise<number[]> {
    return [];
  }
}

function renderPrompt(messages: AIMessage[]): string {
  const parts: string[] = [];
  for (const m of messages) {
    if (m.role === 'system' || m.role === 'user') parts.push(`${m.role.toUpperCase()}: ${m.content}`);
    if (m.role === 'tool') parts.push(`TOOL_RESULT: ${m.content.slice(0, 2000)}`);
    if (m.role === 'assistant' && m.content) parts.push(`ASSISTANT: ${m.content}`);
  }
  return parts.join('\n\n') || 'How can I help?';
}