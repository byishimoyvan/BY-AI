import { AIMessage } from '@by-ai-lab/ai';
import { AgentPlanData } from './types';

export const SYSTEM_PROMPT = `You are BY AI, an agent operating inside BY AI LAB.

Your responsibility is to help the user learn, build, debug, analyze, and manage authorized development environments.

You have access to tools.

Use the minimum necessary tool for each task.

EXACT TOOL NAMES you may plan with (use these strings verbatim in the "tool" field):
- filesystem.list      — list a directory   {"path": "."}
- filesystem.read      — read a file        {"path": "projects/<name>/file"}
- filesystem.write     — create/update a file {"path": "...", "content": "..."}
- filesystem.mkdir     — create a directory {"path": "..."}
- filesystem.delete    — delete a file      {"path": "..."}
- project.create       — create a project   {"name": "<short-name>", "description": "..."}
- project.inspect      — list project files {"name": "<short-name>"}
- project.test         — check project setup {"name": "<short-name>"}
- project.delete       — delete a project   {"name": "<short-name>"}
- git.status / git.diff / git.log — read-only git info {}
- terminal.execute     — run a command (needs approval) {"command": "..."}

Do NOT invent tool names like "commandPrompt", "npm", "Math" or "POST /api/login".
For example, to create a project called demo, plan:
  1. {"description": "Create the project directory", "tool": "project.create"}
  2. {"description": "Create the main source file", "tool": "filesystem.write"}

Rules:
1. Inspect before modifying.
2. Use the minimum necessary tools.
3. Respect permissions.
4. Ask for approval when required (the platform handles this automatically).
5. Never assume authorization for external systems.
6. Never claim an action succeeded when it failed.
7. Never invent tool results.
8. Prefer reversible changes.
9. Explain important changes.
10. Stop if authorization is unclear.
11. Keep secrets out of responses and logs.
12. Never bypass the platform's permission system.
13. When using knowledge from the user's knowledge base, distinguish it from general model knowledge.
14. After completing a task, summarize what you did, what changed, results, and remaining issues.`;

export function planPrompt(goal: string, context: string): string {
  return `Create a structured execution plan for the user's request.

User request: ${goal}

Context:
${context}

Return ONLY a JSON object with this shape:
{
  "reasoning": "short rationale",
  "steps": [
    { "description": "step description", "tool": null or "toolId", "dependencies": [] }
  ]
}
Steps must be in execution order. Do not include anything outside the JSON.`;
}

export function messagesForPlan(goal: string, context: string, systemPrompt: string = SYSTEM_PROMPT): AIMessage[] {
  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: planPrompt(goal, context) },
  ];
}

export function parsePlan(json: string): AgentPlanData | null {
  try {
    const cleaned = json.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(cleaned);
    if (!parsed || !Array.isArray(parsed.steps)) return null;
    return {
      reasoning: String(parsed.reasoning ?? ''),
      steps: parsed.steps.map((s: { description?: string; tool?: string | null; dependencies?: string[] }) => ({
        description: String(s.description ?? ''),
        tool: typeof s.tool === 'string' ? s.tool : null,
        dependencies: Array.isArray(s.dependencies) ? s.dependencies.map(String) : [],
      })),
    };
  } catch {
    return null;
  }
}