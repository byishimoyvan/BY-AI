import { describe, it, expect } from 'vitest';
import { LocalProvider } from './local-provider';
import { AIMessage } from './types';

const plan = JSON.stringify({
  reasoning: 'heuristic plan',
  steps: [
    { description: 'Inspect the workspace', tool: 'filesystem.list', dependencies: [] },
    { description: 'Create the project directory', tool: 'project.create', dependencies: [] },
    { description: 'Create the project files', tool: 'filesystem.write', dependencies: [] },
  ],
});

const base: AIMessage[] = [
  { role: 'system', content: `AGENT_PLAN:${plan}` },
  { role: 'user', content: 'create a project called demo' },
];

describe('LocalProvider (deterministic planner over REAL tools)', () => {
  it('emits the first real tool call for the plan', async () => {
    const r = await new LocalProvider({ workspaceRoot: 'workspace' }).generate(base);
    expect(r.finishReason).toBe('tool_calls');
    expect(r.toolCalls?.[0]?.function.name).toBe('filesystem.list');
  });

  it('advances through the plan after tool results are returned', async () => {
    const lp = new LocalProvider({ workspaceRoot: 'workspace' });
    const first = await lp.generate(base);
    const step2: AIMessage[] = [
      ...base,
      { role: 'assistant', toolCalls: first.toolCalls, content: '' },
      { role: 'tool', toolCallId: first.toolCalls![0].id, content: '[]' },
    ];
    const second = await lp.generate(step2);
    expect(second.toolCalls?.[0]?.function.name).toBe('project.create');
  });

  it('finishes with an accurate summary — never claims simulation', async () => {
    const lp = new LocalProvider({ workspaceRoot: 'workspace' });
    let messages = base;
    const called: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await lp.generate(messages);
      if (!r.toolCalls?.length) {
        expect(r.content).toContain('LOCAL ENGINE');
        return;
      }
      called.push(r.toolCalls[0].function.name);
      messages = [
        ...messages,
        { role: 'assistant', toolCalls: r.toolCalls, content: '' },
        { role: 'tool', toolCallId: r.toolCalls[0].id, content: '{}' },
      ];
    }
    throw new Error(`expected a completion summary, got calls: ${called.join(', ')}`);
  });

  it('never says "simulation" — the local engine executes real tools', async () => {
    const lp = new LocalProvider({ workspaceRoot: 'workspace' });
    const r = await lp.generate(base);
    const text = JSON.stringify(r);
    expect(text.toLowerCase()).not.toContain('simulation');
  });
});