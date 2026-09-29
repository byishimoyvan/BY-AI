import { describe, expect, it } from 'vitest';
import { ConversationalEngine, GENERAL_ASSISTANT_PROMPT } from './chat-engine';
import { AIProvider, AIMessage, AIResponse, AIStreamEvent } from '@by-ai-lab/ai';

function stubProvider(reply: string, fail = false): AIProvider {
  return {
    async generate(messages: AIMessage[]): Promise<AIResponse> {
      if (fail) return { content: 'LOCAL MODEL ERROR: connection refused', finishReason: 'error' };
      const lastUser = [...messages].reverse().find((m) => m.role === 'user');
      // Echo the last user message so tests can assert what reached the model.
      return { content: `${reply} (you said: ${lastUser?.content ?? ''})`, finishReason: 'stop' };
    },
    async *stream(): AsyncGenerator<AIStreamEvent> {
      yield { type: 'done' };
    },
    async embed() {
      return [];
    },
  };
}

describe('ConversationalEngine (phase 10)', () => {
  it('answers a normal question through the real provider interface', async () => {
    const engine = new ConversationalEngine({ provider: stubProvider('Hello! How can I help you?') });
    const r = await engine.handle('Hello');
    expect(r.route.intent).toBe('GENERAL_CHAT');
    expect(r.answer).toContain('Hello! How can I help you?');
    expect(r.answer).toContain('you said: Hello');
    expect(r.modelTried).toBe(true);
  });

  it('sends conversation history so follow-ups keep context', async () => {
    const history = [
      { role: 'user' as const, content: 'What is Python?' },
      { role: 'assistant' as const, content: 'Python is a programming language.' },
    ];
    const engine = new ConversationalEngine({ provider: stubProvider('ok'), history });
    const r = await engine.answer('Who created it?');
    expect(r.answer).toContain('Who created it?');
    expect(r.error).toBeUndefined();
  });

  it('caps the history sent to the model', async () => {
    const seen: AIMessage[][] = [];
    const provider: AIProvider = {
      async generate(messages: AIMessage[]) {
        seen.push(messages);
        return { content: 'ok', finishReason: 'stop' };
      },
      async *stream() {
        yield { type: 'done' as const };
      },
      async embed() {
        return [];
      },
    };
    const history = Array.from({ length: 40 }, (_, i) => ({
      role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
      content: `msg ${i}`,
    }));
    const engine = new ConversationalEngine({ provider, history, maxHistoryTurns: 6 });
    await engine.answer('next question');
    // 1 system + 6 history + 1 user = 8 messages.
    expect(seen[0].length).toBe(8);
  });

  it('returns an honest error instead of a fake answer when the model fails', async () => {
    const engine = new ConversationalEngine({ provider: stubProvider('', true) });
    const r = await engine.answer('What is gravity?');
    expect(r.answer).toBe('');
    expect(r.error).toContain('LOCAL MODEL ERROR');
  });

  it('hands workflow requests back to the agent instead of answering', async () => {
    const engine = new ConversationalEngine({ provider: stubProvider('should not be used') });
    const r = await engine.handle('Create a project called demo.');
    expect(r.route.toolWorkflow).toBe(true);
    expect(r.answer).toBe('');
    expect(r.modelTried).toBe(false);
  });

  it('injects retrieval context into the prompt', async () => {
    const seen: AIMessage[][] = [];
    const provider: AIProvider = {
      async generate(messages: AIMessage[]) {
        seen.push(messages);
        return { content: 'answered from context', finishReason: 'stop' };
      },
      async *stream() {
        yield { type: 'done' as const };
      },
      async embed() {
        return [];
      },
    };
    const engine = new ConversationalEngine({ provider });
    const r = await engine.answer('What does the guide say?', undefined, {
      sources: [{ kind: 'knowledge', name: 'guide.pdf, page 3', content: 'Deploy on Fridays.', confidence: 'HIGH' }],
    });
    expect(r.answer).toBe('answered from context');
    const systemText = seen[0].filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    expect(systemText).toContain('guide.pdf, page 3');
    expect(systemText).toContain('Deploy on Fridays.');
  });

  it('keeps the general assistant prompt free of tool noise', () => {
    expect(GENERAL_ASSISTANT_PROMPT).toContain('general-purpose AI assistant');
    expect(GENERAL_ASSISTANT_PROMPT).toContain('Never invent tool results');
  });
});
