import { randomUUID } from 'crypto';
import type { AIToolCall } from '@by-ai-lab/ai';
import type { AgentPlanData } from './types';

/**
 * Deterministic (offline) plan stepping. Used ONLY as a last-resort fallback
 * when the live AI model is unreachable (no credits, network failure) and the
 * user asked for a goal the existing heuristic planner already knows how to
 * satisfy. It never fabricates success: every synthesized tool call is executed
 * through the REAL registry, the REAL permission/approval services and the REAL
 * PathSecurity checks, and steps that cannot be expressed deterministically are
 * refused with a clear reason instead of being guessed at.
 */
export interface StepSettled {
  (description: string): boolean;
}

/** The name being created/edited by a request, e.g. "demo" in "create a project called demo". */
export function inferProjectName(goal: string): string {
  const named = goal.match(/called\s+([a-zA-Z0-9_-]+)/i);
  const known = goal.match(/\b(hello|demo|test|inventory|dashboard)[a-zA-Z0-9_-]*/i);
  const name = named?.[1] ?? known?.[0] ?? 'app';
  return name.toLowerCase();
}

function localProjectFile(project: string): string {
  return [
    `// ${project} — created by BY AI (local, real file)`,
    `const http = require('http');`,
    `const port = process.env.PORT || 3000;`,
    `http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('${project} is online.\\n'); }).listen(port);`,
    `console.log('${project} listening on http://localhost:' + port);`,
    ``,
  ].join('\n');
}

/**
 * Safe deterministic arguments for a plan step, or null when none exist.
 * `null` means: do NOT guess — report that this step needs a live model.
 */
export function synthesizeArgsFor(tool: string, goal: string): Record<string, unknown> | null {
  const project = inferProjectName(goal);
  switch (tool) {
    case 'filesystem.list':
      return { path: '.' };
    case 'project.create':
      return { name: project, description: `Created from request: ${goal}` };
    case 'filesystem.mkdir':
      return { path: `projects/${project}` };
    case 'filesystem.write':
      return { path: `projects/${project}/server.js`, content: localProjectFile(project) };
    case 'filesystem.read':
      return { path: `projects/${project}/server.js` };
    case 'project.inspect':
      return { name: project };
    case 'project.test':
      return { name: project };
    case 'git.status':
      return {};
    case 'git.diff':
      return {};
    case 'git.log':
      return {};
    default:
      return null;
  }
}

/** First unsettled plan step that maps to a tool, or null when none is left to run. */
export function nextLocalStep(plan: AgentPlanData, isSettled: StepSettled): { description: string; tool: string } | null {
  for (const step of plan.steps) {
    if (!step.tool || isSettled(step.description)) continue;
    return { description: step.description, tool: step.tool };
  }
  return null;
}

/** Builds the tool call for the next local step, or null if it cannot be expressed. */
export function buildLocalToolCall(plan: AgentPlanData, goal: string, isSettled: StepSettled): AIToolCall | null {
  const step = nextLocalStep(plan, isSettled);
  if (!step) return null;
  const args = synthesizeArgsFor(step.tool, goal);
  if (args === null) return null;
  return {
    id: `call_local_${randomUUID().slice(0, 10)}`,
    type: 'function',
    function: { name: step.tool, arguments: JSON.stringify(args) },
  };
}

/**
 * First plan step that can no longer advance (no tool, or a tool we refuse to
 * guess args for) and is not settled. null means every step is actionable.
 */
export function stuckLocalStep(plan: AgentPlanData, goal: string, isSettled: StepSettled): { description: string; tool: string | null } | null {
  for (const step of plan.steps) {
    if (isSettled(step.description)) continue;
    if (!step.tool) return { description: step.description, tool: null };
    if (synthesizeArgsFor(step.tool, goal) === null) return { description: step.description, tool: step.tool };
  }
  return null;
}

/** Honest per-step summary used when a local run finishes. */
export function summarizeLocalPlan(plan: AgentPlanData, isExecuted: StepSettled, isFailed: StepSettled): string {
  return plan.steps
    .map((s) => {
      const state = isExecuted(s.description) ? 'done' : isFailed(s.description) ? 'skipped' : 'pending';
      return `  - ${s.description} [${state}]`;
    })
    .join('\n');
}