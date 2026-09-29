import { describe, expect, it } from 'vitest';
import { PlanValidator, ToolPolicy } from './plan-validator';
import { AgentPlanData } from './types';

const tools = new Map<string, ToolPolicy>([
  ['filesystem.list', { requiresApproval: false }],
  ['filesystem.write', { requiresApproval: false }],
  ['filesystem.delete', { requiresApproval: true, approvalReason: 'Destructive' }],
]);

function plan(steps: AgentPlanData['steps']): AgentPlanData {
  return { reasoning: 'test', steps };
}

const one = (tool: string | null, dependencies: string[] = []): AgentPlanData['steps'][number] => ({
  description: 'do it',
  tool,
  dependencies,
});

describe('PlanValidator (Phase-4 tile: plan gating)', () => {
  it('accepts a valid plan with known tools and no approvals', () => {
    const r = new PlanValidator(tools).validate(
      plan([one('filesystem.list'), one('filesystem.write', ['filesystem.list'])]),
    );
    expect(r.valid).toBe(true);
    expect(r.requiresApproval).toBe(false);
    expect(r.issues).toHaveLength(0);
  });

  it('BLOCKs an unknown tool', () => {
    const r = new PlanValidator(tools).validate(plan([one('docker.run')]));
    expect(r.valid).toBe(false);
    expect(r.issues[0].severity).toBe('BLOCK');
    expect(r.issues[0].message).toContain('docker.run');
  });

  it('flags approval when a step uses a destructive tool', () => {
    const r = new PlanValidator(tools).validate(plan([one('filesystem.delete')]));
    expect(r.valid).toBe(true);
    expect(r.requiresApproval).toBe(true);
  });

  it('BLOCKs a plan with no steps', () => {
    const r = new PlanValidator(tools).validate(plan([]));
    expect(r.valid).toBe(false);
  });

  it('flags a null-tool step for approval only when configured', () => {
    const off = new PlanValidator(tools).validate(plan([one(null)]));
    expect(off.requiresApproval).toBe(false);
    const on = new PlanValidator(tools, true).validate(plan([one(null)]));
    expect(on.requiresApproval).toBe(true);
  });
});
