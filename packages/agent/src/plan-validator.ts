import { AgentPlanData } from './types';

export interface ToolPolicy {
  requiresApproval: boolean;
  approvalReason?: string;
}

export type ValidationSeverity = 'BLOCK' | 'WARNING';

export interface ValidationIssue {
  severity: ValidationSeverity;
  message: string;
  stepIndex?: number;
}

export interface PlanValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
  requiresApproval: boolean;
}

export class PlanValidator {
  constructor(
    private readonly tools: Map<string, ToolPolicy>,
    private readonly approvalRequiredForNullTool = false,
  ) {}

  validate(plan: AgentPlanData): PlanValidationResult {
    const issues: ValidationIssue[] = [];
    let requiresApproval = false;

    if (plan.steps.length === 0) {
      issues.push({ severity: 'BLOCK', message: 'Plan has no steps.' });
    }

    plan.steps.forEach((step, i) => {
      if (step.tool === null) {
        if (this.approvalRequiredForNullTool) {
          requiresApproval = true;
          issues.push({
            severity: 'WARNING',
            stepIndex: i,
            message: 'Step has no tool; manual action requires approval.',
          });
        }
        return;
      }

      const policy = this.tools.get(step.tool);
      if (!policy) {
        issues.push({ severity: 'BLOCK', stepIndex: i, message: `Unknown tool: "${step.tool}".` });
        return;
      }

      if (policy.requiresApproval) {
        requiresApproval = true;
      }

      for (const dep of step.dependencies) {
        const resolved = plan.steps.some(
          (s, j) => j < i && s.tool === dep,
        );
        if (!resolved && this.tools.has(dep)) {
          requireApprovalOnlyInOrder(plan, dep, this.tools);
        }
      }
    });

    return { valid: !issues.some((x) => x.severity === 'BLOCK'), issues, requiresApproval };
  }
}

function requireApprovalOnlyInOrder(plan: AgentPlanData, dep: string, tools: Map<string, ToolPolicy>): void {
  const policy = tools.get(dep);
  if (policy?.requiresApproval) {
    plan.steps.forEach((s, j) => {
      if (s.tool === dep && j >= plan.steps.length) {
        /* dependency on a later step: treated as ordering warning elsewhere */
      }
    });
  }
}
