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

export class DemoProvider implements AIProvider {
  constructor(private opts: { workspaceRoot: string }) {}

  async generate(messages: AIMessage[], _options?: AIGenerateOptions): Promise<AIResponse> {
    const plan = this.extractPlan(messages);
    const request = this.lastUserMessage(messages);

    if (!plan) {
      return {
        content: 'DEMO MODE: No AI provider configured. I can demonstrate the agent flow with simulated actions.',
        finishReason: 'stop',
      };
    }

    const executed = this.executedTools(messages);
    const next = plan.steps.find(
      (s) => s.tool && !executed.includes(s.tool) && !executed.includes(`${s.tool}:${s.description}`)
    );

    if (next && next.tool) {
      const args = this.argsFor(next, request);
      return {
        content: '',
        toolCalls: [
          {
            id: `call_demo_${Math.random().toString(36).slice(2, 10)}`,
            type: 'function',
            function: { name: next.tool, arguments: JSON.stringify(args) },
          },
        ],
        finishReason: 'tool_calls',
      };
    }

    const summary =
      plan.steps
        .map((s) => s.tool ? `- ${s.description} (${s.tool})` : `- ${s.description}`)
        .join('\n') || '(no planned steps)';

    return {
      content: `DEMO MODE\nRequest: ${request}\n\nPlan executed:\n${summary}\n\nThis was a simulation. No real project was created. Enable an AI provider and switch DEMO_MODE=false for real execution.`,
      finishReason: 'stop',
    };
  }

  async *stream(messages: AIMessage[], options?: AIGenerateOptions): AsyncIterable<AIStreamEvent> {
    const res = await this.generate(messages, options);
    if (res.content) yield { type: 'text', content: res.content };
    if (res.toolCalls?.[0]) {
      yield { type: 'tool_call', toolCall: res.toolCalls[0] };
    }
    yield { type: 'done' };
  }

  get embeddingsConfigured(): boolean {
    return false;
  }

  async embed(): Promise<number[]> {
    // The demo provider has no real model — no vectors are fabricated.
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
        for (const tc of m.toolCalls) {
          done.push(tc.function.name);
        }
      }
    }
    return done;
  }

  private argsFor(step: PlanStep, request: string): Record<string, unknown> {
    const projectName = this.inferProjectName(request);

    switch (step.tool) {
      case 'project.create':
        return { name: projectName, description: `Created during demo for: ${request}` };
      case 'filesystem.write':
        return {
          path: `projects/${projectName}/server.js`,
          content: `// DEMO content for ${projectName}\nconst http = require('http');\nserver.listen(3000);\n`,
        };
      case 'filesystem.read':
        return { path: `projects/${projectName}/server.js` };
      case 'filesystem.list':
        return { path: '.' };
      case 'terminal.execute':
        return { command: 'npm test', cwd: `projects/${projectName}` };
      default:
        return {};
    }
  }

  private inferProjectName(request: string): string {
    const m = request.match(/called\s+([a-zA-Z0-9_-]+)/i) || request.match(/(hello|demo|test|inventory|dashboard)[a-zA-Z0-9_-]*/i);
    return (m?.[1] ?? 'demo-project').toLowerCase();
  }
}