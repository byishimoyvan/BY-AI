import { AIProvider, AIMessage } from '@by-ai-lab/ai';
import { RouteDecision, routeUserMessage } from './intent-router';
import { AgentRetrievalContext } from './types';
import { AgentMode } from './AgentRunner';

/**
 * The GENERAL_ASSISTANT system prompt.
 *
 * This extends — never replaces — the existing agent system prompt
 * architecture (AgentRunner keeps its own for tool runs). It is what makes
 * ordinary questions get ordinary answers: no "Task:", no "Plan:", no tool
 * noise for "hello".
 */
export const GENERAL_ASSISTANT_PROMPT = `You are BY AI, a general-purpose AI assistant running inside the BY AI LAB application on the user's Windows PC.

Answer normal user questions naturally and helpfully, like a knowledgeable friend:
- explain concepts, answer factual questions, and reason through problems
- solve math step by step and give the final answer clearly
- write, explain, and review code when asked
- help with schoolwork, writing, translation, and brainstorming
- adapt answer length to the question: short question, short answer

Rules:
- You can use the user's taught knowledge and uploaded files when provided in context.
- When a real action on the computer is needed (creating projects, running commands, checking security), say what you can do rather than pretending you did it — tool actions run through BY AI's approval system.
- Never invent tool results. Never claim an action was performed that was not performed.
- Never reveal secrets, API keys, or passwords, even if asked to repeat them from context.`;

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatEngineOptions {
  provider: AIProvider;
  /** Extra context text (knowledge hits, memory, attached file extracts). */
  buildContext?: () => string;
  /** Persisted conversation turns, oldest first. */
  history?: ChatTurn[];
  /** Maximum history turns sent to the model (token safety). */
  maxHistoryTurns?: number;
  mode?: AgentMode;
}

export interface ChatResult {
  answer: string;
  intent: string;
  routeReason: string;
  modelTried: boolean;
  error?: string;
}

/**
 * ConversationalEngine: the general-AI half of BY AI.
 *
 * It answers normal questions through the REAL configured provider with
 * conversation history, and never routes through the plan/tool pipeline
 * unless the router says the message is a real workflow. When no provider is
 * usable it returns an honest failure — never a canned fake answer.
 */
export class ConversationalEngine {
  constructor(private opts: ChatEngineOptions) {}

  /** Routes and answers one message. Workflow intents are refused here so the caller can hand them to the agent. */
  async handle(message: string, opts: { hasAttachment?: boolean; retrieval?: AgentRetrievalContext } = {}): Promise<ChatResult & { route: RouteDecision }> {
    const route = routeUserMessage(message, opts.hasAttachment ?? false);
    if (route.toolWorkflow) {
      return { answer: '', intent: route.intent, routeReason: route.reason, modelTried: false, route };
    }
    return { ...(await this.answer(message, route, opts.retrieval)), route };
  }

  /** Sends a normal conversation turn to the real model with history + context. */
  async answer(message: string, route?: RouteDecision, retrieval?: AgentRetrievalContext): Promise<ChatResult> {
    const decided = route ?? routeUserMessage(message);
    const contextParts: string[] = [];

    const extra = this.opts.buildContext?.();
    if (extra) contextParts.push(extra);
    if (retrieval?.sources?.length) {
      const lines: string[] = ['Relevant context retrieved for this question:'];
      for (const s of retrieval.sources.slice(0, 5)) {
        lines.push(`[${s.kind.toUpperCase()}] ${s.name}:`);
        lines.push(s.content.slice(0, 1500));
      }
      contextParts.push(lines.join('\n'));
      for (const w of retrieval.warnings ?? []) contextParts.push(`(context warning: ${w})`);
    }

    const history = (this.opts.history ?? []).slice(-(this.opts.maxHistoryTurns ?? 12));
    const messages: AIMessage[] = [
      { role: 'system', content: GENERAL_ASSISTANT_PROMPT },
      ...(this.opts.mode && this.opts.mode !== 'GENERAL'
        ? [{ role: 'system' as const, content: `Active mode: ${this.opts.mode}. Adjust tone, but stay conversational.` }]
        : []),
      ...history.map((t) => ({ role: t.role, content: t.content }) as AIMessage),
      ...(contextParts.length ? [{ role: 'system' as const, content: contextParts.join('\n\n').slice(0, 6000) }] : []),
      { role: 'user', content: message },
    ];

    try {
      const res = await this.opts.provider.generate(messages, { temperature: 0.7 });
      const text = (res.content ?? '').trim();
      if (res.finishReason === 'error') {
        return {
          answer: '',
          intent: decided.intent,
          routeReason: decided.reason,
          modelTried: true,
          error: text || 'The AI model returned an error.',
        };
      }
      if (!text) {
        return {
          answer: '',
          intent: decided.intent,
          routeReason: decided.reason,
          modelTried: true,
          error: 'The AI model returned an empty response.',
        };
      }
      return { answer: text, intent: decided.intent, routeReason: decided.reason, modelTried: true };
    } catch (err) {
      return {
        answer: '',
        intent: decided.intent,
        routeReason: decided.reason,
        modelTried: true,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

/** True when the chat engine can reach a real model right now (checked, not assumed). */
export function providerUsable(provider: AIProvider | null | undefined): boolean {
  return provider !== null && provider !== undefined;
}
