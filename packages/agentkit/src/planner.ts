import path from 'path';
import { AgentKitError, PlanStep, TaskKind, TaskPlan } from './types';

/**
 * Sections 14–15 — Task planner + task graph.
 *
 * The planner converts a user request into an ordered, dependency-aware plan
 * of DETERMINISTIC steps (tools / edits / commands / verifications). The
 * Phase 75 rule: the planner must not blindly execute everything — mutating
 * steps are marked, and the runtime asks for approval before running them.
 *
 * `buildPlan` ships honest deterministic builders for the common request
 * shapes; unknown requests become a single INSPECT + ANALYZE skeleton the
 * caller can enrich. The model is never asked to invent steps at runtime.
 */
export interface PlannerContext {
  /** The project root the agent works on (absolute paths in plans point here). */
  workspaceRoot: string;
}

export class TaskPlanner {
  constructor(private readonly ctx: PlannerContext) {}

  buildPlan(taskId: string, request: string): TaskPlan {
    const steps = this.stepsFor(request.trim());
    const mutating = steps.some((s) => s.kind === 'EDIT' || s.kind === 'COMMAND');
    return {
      taskId,
      goal: request.trim(),
      steps: steps.slice(0, 50),
      mutating,
      createdAt: new Date().toISOString(),
    };
  }

  private stepsFor(request: string): PlanStep[] {
    const lower = request.toLowerCase();

    // "run the tests" / "run tests" / "npm test"
    if (/\b(run|execute)\b[^.?!]{0,20}\btests?\b/i.test(request)) {
      return [this.commandStep('s1', 'Run the test suite', 'npm run test'), this.verifyCommandStep('s2', 'Tests exit 0', 'npm run test', ['s1'])];
    }

    // "check my project" / "inspect the project"
    if (/\b(check|inspect|look at|review|analyze|analyse)\b[^.?!]{0,30}\b(project|repo|repository|codebase)\b/i.test(lower)) {
      return [
        { id: 's1', title: 'Inspect project structure', kind: 'INSPECT' as TaskKind, tool: 'filesystem.list', args: { path: '.' }, dependsOn: [] },
        { id: 's2', title: 'Read package.json', kind: 'INSPECT' as TaskKind, tool: 'filesystem.read', args: { path: this.abs('package.json') }, dependsOn: [] },
      ];
    }

    // "find why upload is broken" style: inspect → analyze skeleton.
    if (/\b(find|diagnose|debug|why)\b[^.?!]{0,40}\b(broken|bug|issue|error|fail)/i.test(lower)) {
      return [
        { id: 's1', title: 'Inspect project structure', kind: 'INSPECT' as TaskKind, tool: 'filesystem.list', args: { path: '.' }, dependsOn: [] },
        { id: 's2', title: 'Analyze findings', kind: 'ANALYZE' as TaskKind, dependsOn: ['s1'] },
      ];
    }

    // Default skeleton: inspect + analyze. Honest — it does not pretend to fix.
    return [
      { id: 's1', title: 'Inspect project structure', kind: 'INSPECT' as TaskKind, tool: 'filesystem.list', args: { path: '.' }, dependsOn: [] },
      { id: 's2', title: 'Analyze findings', kind: 'ANALYZE' as TaskKind, dependsOn: ['s1'] },
    ];
  }

  /** Plans reference project files absolutely so any authorized root resolves them. */
  private abs(p: string): string {
    return path.resolve(this.ctx.workspaceRoot, p);
  }

  private commandStep(id: string, title: string, command: string, dependsOn: string[] = []): PlanStep {
    return { id, title, kind: 'COMMAND', command, args: { command }, dependsOn };
  }

  private verifyCommandStep(id: string, title: string, command: string, dependsOn: string[] = []): PlanStep {
    return {
      id,
      title,
      kind: 'VERIFY',
      verify: { kind: 'commandExitZero', command },
      dependsOn,
    };
  }
}

/**
 * Dependency-ordered execution of plan steps. Dependent steps run strictly in
 * order; independent READ_ONLY steps may run concurrently (bounded).
 */
export class TaskGraph {
  constructor(private readonly steps: PlanStep[]) {}

  /**
   * The execution order: batches of steps whose dependencies are all satisfied.
   * Throws when a cycle or a missing dependency is detected.
   */
  batches(): PlanStep[][] {
    const done = new Set<string>();
    const remaining = [...this.steps];
    const batches: PlanStep[][] = [];
    const maxRounds = this.steps.length + 1;

    for (let round = 0; round < maxRounds && remaining.length > 0; round++) {
      const ready = remaining.filter((s) => s.dependsOn.every((d) => done.has(d)));
      if (ready.length === 0) {
        throw new AgentKitError('INVALID_INPUT', 'Task plan contains a dependency cycle or missing dependency.');
      }
      batches.push(ready);
      for (const s of ready) {
        done.add(s.id);
        remaining.splice(remaining.indexOf(s), 1);
      }
    }
    return batches;
  }
}
