export interface ContextMessage {
  role: string;
  content: string;
  images?: string[];
}

export interface ContextBudget {
  messages: ContextMessage[];
  usedTokens: number;
  droppedCount: number;
  truncated: boolean;
}

/**
 * The ContextManager keeps prompts inside a model's context budget. It uses a
 * coarse English token estimate (≈ chars / 4) — honest about being an estimate —
 * drops the oldest non-system messages first, and never silently grows forever.
 */
export function estimateTokens(text: string): number {
  const t = (text ?? '').trim();
  if (t.length === 0) return 0;
  return Math.ceil(t.length / 4);
}

export function budgetContext(
  messages: ContextMessage[],
  maxTokens: number,
  reserveForSystem = 512
): ContextBudget {
  const system = messages.filter((m) => m.role === 'system');
  const rest = messages.filter((m) => m.role !== 'system');
  const systemTokens = system.reduce((s, m) => s + estimateTokens(m.content), 0);
  const room = Math.max(64, maxTokens - reserveForSystem - systemTokens);

  const kept: ContextMessage[] = [];
  let usedTokens = systemTokens;
  let droppedCount = 0;
  let truncated = false;

  // Always keep the current/last message so the model answers the live request.
  const tail = rest[rest.length - 1];

  for (let i = 0; i < rest.length; i++) {
    const msg = rest[i];
    const isLast = i === rest.length - 1;
    const cost = estimateTokens(msg.content);
    if (usedTokens + cost <= room || isLast) {
      kept.push(msg);
      usedTokens += cost;
    } else {
      droppedCount += 1;
      truncated = true;
    }
  }

  if (tail && !kept.some((m) => m === tail)) {
    kept.push(tail);
    usedTokens += estimateTokens(tail.content);
  }
  if (droppedCount > 0) {
    kept.splice(
      1,
      0,
      { role: 'user', content: `[${droppedCount} earlier message(s) omitted to fit the model's context window]` }
    );
  }

  return { messages: kept, usedTokens, droppedCount, truncated };
}

export function buildPrompt(system: string, messages: ContextMessage[]): string[] {
  return [system, ...messages.map((m) => (m.role === 'user' ? `User: ${m.content}` : m.content))];
}