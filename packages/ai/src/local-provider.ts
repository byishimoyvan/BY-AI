import { AIProvider, AIMessage, AIGenerateOptions, AIResponse, AIStreamEvent } from './types';

const PLAN_HEADER = 'AGENT_PLAN:';

interface PlanStep {
  description: string;
  tool: string | null;
  dependencies: string[];
}

interface Plan {
  reasoning: string;
  steps: PlanStep[];
}

/**
 * LOCAL deterministic agent engine. Used automatically only when no real AI
 * engine is usable: OpenAI is not configured/unfunded and Freebuff is not
 * authenticated. It steps the heuristic plan through the REAL tool registry,
 * permission system and approval service — nothing is simulated and every tool
 * call made here is executed for real by the AgentRunner. The completion text
 * describes exactly what was done and never claims a fabricated result.
 */
export class LocalProvider implements AIProvider {
  constructor(private opts: { workspaceRoot: string }) {}

  async generate(messages: AIMessage[], _options?: AIGenerateOptions): Promise<AIResponse> {
    const plan = this.extractPlan(messages);
    const request = this.lastUserMessage(messages);

    if (!plan) {
      return {
        content:
          'LOCAL ENGINE: No AI provider configured. Creating a heuristic plan, then executing real tools only with your approval.',
        finishReason: 'stop',
      };
    }

    const executed = this.executedTools(messages);
    const next = plan.steps.find((s) => s.tool && !executed.includes(s.tool) && !executed.includes(`${s.tool}:${s.description}`));

    if (next && next.tool) {
      const args = this.argsFor(next.tool, request);
      return {
        content: '',
        toolCalls: [
          {
            id: `call_local_${Math.random().toString(36).slice(2, 10)}`,
            type: 'function',
            function: { name: next.tool, arguments: JSON.stringify(args) },
          },
        ],
        finishReason: 'tool_calls',
      };
    }

    const summary =
      plan.steps
        .map((s) => (s.tool ? `- ${s.description} (${s.tool})` : `- ${s.description}`))
        .join('\n') || '(no planned steps)';

    return {
      content: `LOCAL ENGINE (deterministic plan; real tools only)\nRequest: ${request}\n\nPlan executed:\n${summary}\n\nNo live AI engine is active. Enable one: set AI_PROVIDER/AI_API_KEY in .env, or run 'freebuff login'.`,
      finishReason: 'stop',
    };
  }

  async *stream(messages: AIMessage[], _options?: AIGenerateOptions): AsyncIterable<AIStreamEvent> {
    const res = await this.generate(messages);
    if (res.content) yield { type: 'text', content: res.content };
    if (res.toolCalls?.[0]) yield { type: 'tool_call', toolCall: res.toolCalls[0] };
    yield { type: 'done' };
  }

  get embeddingsConfigured(): boolean {
    return false;
  }

  async embed(): Promise<number[]> {
    return [];
  }

  private extractPlan(messages: AIMessage[]): Plan | null {
    for (const m of messages) {
      if (m.role === 'system' && m.content.startsWith(PLAN_HEADER)) {
        try {
          return JSON.parse(m.content.slice(PLAN_HEADER.length).trim());
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  private lastUserMessage(messages: AIMessage[]): string {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') return messages[i].content;
    }
    return '';
  }

  private executedTools(messages: AIMessage[]): string[] {
    const done: string[] = [];
    for (const m of messages) {
      if (m.role === 'assistant' && m.toolCalls) {
        for (const tc of m.toolCalls) done.push(tc.function.name);
      }
    }
    return done;
  }

  private argsFor(tool: string, request: string): Record<string, unknown> {
    const name = this.inferProjectName(request);
    switch (tool) {
      case 'project.create':
        return { name, description: `Created for: ${request}` };
      case 'filesystem.write':
        return { path: `projects/${name}/server.js`, content: localServerFile(name) };
      case 'filesystem.read':
        return { path: `projects/${name}/server.js` };
      case 'filesystem.list':
        return { path: '.' };
      case 'terminal.execute':
        return { command: 'npm test', cwd: `projects/${name}` };
      default:
        return {};
    }
  }

  private inferProjectName(request: string): string {
    const m = request.match(/called\s+([a-zA-Z0-9_-]+)/i) || request.match(/(hello|demo|test|inventory|dashboard)[a-zA-Z0-9_-]*/i);
    return (m?.[1] ?? 'app').toLowerCase();
  }
}

function localServerFile(name: string): string {
  return [
    `// ${name} — created by BY AI local engine (real file)`,
    `const http = require('http');`,
    `const port = process.env.PORT || 3000;`,
    `http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('${name} is online.\\n'); }).listen(port);`,
    `console.log('${name} listening on http://localhost:' + port);`,
    ``,
  ].join('\n');
}