import { BYAIRuntime } from '@by-ai-lab/runtime';
import { renderTable } from '../ui';
import { CliUsageError, ParsedArgs } from '../args';

export async function configCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const action = args.positional[0];

  if (action === 'privacy') {
    console.log('BY AI privacy & security posture (what the code actually does):');
    console.log('');
    console.log('  Memory (byai teach/memory):');
    console.log('    - Keys that look like secrets (password, token, apikey, private key...) are refused.');
    console.log('    - Values are redacted with SecretRedactor before storage ([REDACTED]).');
    console.log('    - Memory is scoped per user (userId) and expired entries are pruned.');
    console.log('    - Memory is recall-only context; it never grants permissions.');
    console.log('');
    console.log('  Knowledge (byai learn/knowledge):');
    console.log('    - .gitignore/.byaiignore honoured; node_modules, build output, .env*, keys are skipped.');
    console.log('    - Secret-like values found inside documents are redacted before indexing.');
    console.log('    - URL ingestion blocks private/loopback addresses (SSRF guard) and honours robots.txt.');
    console.log('    - Everything runs locally; no knowledge or memory leaves this machine.');
    console.log('');
    console.log('  Agent (byai run/ask):');
    console.log('    - Tool calls go through permission + approval gates; change sets are diffed before write.');
    console.log('    - Port 3000 (BY HOMIE) is never used, terminated or modified.');
    console.log('');
    console.log('  Configuration:');
    console.log('    - API keys live in .env (git-ignored) and are never printed; secrets are redacted in logs.');
    return;
  }

  if (action !== undefined) {
    throw new CliUsageError(`Unknown config action '${action}'. Use: config | config privacy`);
  }

  const summary = await runtime.configSummary();
  const rows = Object.entries(summary).map(([k, v]) => [k, v]);
  console.log(renderTable(['key', 'value'], rows));
}