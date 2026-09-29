import { BYAIRuntime } from '@by-ai-lab/runtime';
import { AIMessage } from '@by-ai-lab/ai';

const ACTIVE_BADGE: Record<string, string> = {
  localmodel: 'LOCAL MODEL',
  freebuff: 'FREEBUFF',
  openai: 'OPENAI',
  local: 'LOCAL',
};

/**
 * `byai ai status|provider|test`
 *
 * Every line here is the result of a REAL check (binary probes + env):
 * nothing is assumed, nothing is simulated, and switching engines is
 * transparent (AI_PROVIDER / AI_API_KEY). `ai test` only runs when a live
 * engine is actually usable and never fabricates a pass.
 */
export async function aiCommand(runtime: BYAIRuntime, args: { positional: string[] }): Promise<void> {
  const sub = (args.positional[0] ?? 'status').toLowerCase();
  const report = await runtime.aiStatus();

  switch (sub) {
    case 'status':
    case 'provider': {
      console.log(`BY AI AI engine`);
      console.log(`---------------`);
      console.log(`Active     : [${ACTIVE_BADGE[report.activeKind] ?? report.activeKind}] ${report.activeKind}`);
      console.log(`Why        : ${report.activeReason}`);

      for (const engine of report.enginesAvailable) {
        const ok = engine.usable ? 'yes' : 'no ';
        console.log(
          `- ${engine.kind.padEnd(8, ' ')} usable=${ok} -> ${engine.note}`
        );
      }

      if (report.freebuff.installed) {
        console.log(
          `Freebuff   : installed${report.freebuff.version ? ` (v${report.freebuff.version})` : ''}, auth=requires interactive 'freebuff login'`
        );
      } else {
        console.log(`Freebuff   : not installed (npm install -g freebuff)`);
      }
      if (report.localModel.running) {
        console.log(
          `Local model: ${report.localModel.models.length ? report.localModel.models.join(', ') : 'server running but NO model pulled'} (${report.localModel.baseUrl})`
        );
      } else {
        console.log(`Local model: not available — ${report.localModel.detail}`);
      }
      console.log(
        `OpenAI     : ${report.openai.configured ? `configured (${report.openai.model})` : 'no API key configured'}`
      );
      console.log(
        `Hint       : set AI_PROVIDER=localmodel|freebuff|openai|local|auto, or AI_LOCAL_MODEL / AI_OLLAMA_URL. No local model? Install Ollama then 'ollama pull llama3.2'.`
      );
      return;
    }

    case 'test': {
      console.log(`BY AI AI engine test`);
      console.log(`-------------------`);

      if (report.activeKind === 'localmodel' && !report.localModel.models.length) {
        console.log(
          `Result     : FAIL — a local model server answered but has no model pulled. Run: ollama pull llama3.2`
        );
        return;
      }

      if (report.activeKind === 'freebuff') {
        if (!report.freebuff.installed) {
          console.log(`Result     : FAIL — engine would be Freebuff but it is not installed (npm install -g freebuff).`);
          return;
        }
        console.log(
          `SKIP: Freebuff is installed but its interface is an interactive chat TUI. A headless live probe would block on 'freebuff login'. Run 'freebuff login' interactively, then 'byai ai test' again.`
        );
        return;
      }

      const resolution = await runtime.aiProviderResolution();
      console.log(`Provider   : ${resolution.label}`);
      const messages: AIMessage[] = [
        { role: 'system', content: 'Reply with exactly: OKAY' },
        { role: 'user', content: 'Reply with exactly the single word OKAY.' },
      ];
      try {
        const res = await resolution.provider.generate(messages);
        const text = (res.content ?? '').trim() || '(no text, finishReason=' + res.finishReason + ')';
        console.log(`Response   : ${text.slice(0, 300)}`);
        if (res.finishReason === 'error') {
          console.log(`Result     : FAIL — the live engine reported an error (see Response).`);
        } else {
          console.log(`Result     : OK — live engine responded.`);
        }
      } catch (err) {
        console.log(`Result     : FAIL — ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    default: {
      console.log(`Unknown subcommand: ${sub}`);
      console.log(`Usage: byai ai <status|provider|test>`);
    }
  }
}