/**
 * Turns an agent run failure into a readable, honest CLI report. This is what
 * `byai ask` prints instead of a bare "Result (FAILED):" — the real exception
 * is never hidden.
 */
export interface RunFailureSummaryInput {
  status: string;
  error?: string;
  toolCalls?: Array<{
    tool: string;
    error?: string;
    approved?: boolean;
  }>;
}

function reasonFor(error: string): string {
  const e = error.toLowerCase();
  if (e.includes('no credits') || e.includes('credit_balance') || e.includes('billing')) {
    return 'The model provider account has no credits. Add credits, or switch AI_MODEL/AI_BASE_URL in .env.';
  }
  if (e.includes('ai error') || e.includes('fetch failed') || e.includes('econn') || e.includes('ecert') || e.includes('network') || e.includes('timeout') || e.includes('unreachable')) {
    return 'The model provider is unreachable or returned an error. Check credits, internet access, and AI_MODEL/AI_BASE_URL.';
  }
  if (e.includes('no deterministic') || e.includes('offline') || e.includes('local fallback')) {
    return 'This step cannot be executed without a live AI model (offline fallback refuses to guess).';
  }
  if (e.includes('rejected') || e.includes('approval')) {
    return 'An approval was required and was not granted, so the action did not run.';
  }
  if (e.includes('iteration limit') || e.includes('max iterations')) {
    return 'The agent reached its iteration limit before finishing.';
  }
  if (e.includes('permission') || e.includes('blocked') || e.includes('not authorized')) {
    return 'The action was refused by the security/permission policy.';
  }
  return 'See the error text above; it is the real exception from the run.';
}

export function describeRunFailure(input: RunFailureSummaryInput): string {
  const lines: string[] = [];

  for (const call of input.toolCalls ?? []) {
    if (!call.error) continue;
    lines.push(`Tool: ${call.tool}`);
    lines.push(`Error: ${call.error}`);
    lines.push(`Reason: ${reasonFor(call.error)}`);
    lines.push('');
  }

  if (input.error) {
    lines.push(`Error: ${input.error}`);
    lines.push(`Reason: ${reasonFor(input.error)}`);
  }

  if (lines.length === 0) {
    lines.push('Reason: No detailed failure information was recorded for this run.');
  }

  return lines.join('\n').trimEnd();
}