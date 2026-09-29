import readline from 'readline';
import { BYAIRuntime } from '@by-ai-lab/runtime';
import { AgentRunner, ConversationalEngine, ChatTurn, RouteDecision } from '@by-ai-lab/agent';
import { RequestPipeline } from '@by-ai-lab/router';
import { banner, withRuntime } from './bootstrap';
import { helpText, box } from './ui';
import { runAgentTask } from './agent';
import { statusCommand } from './commands/status';
import { doctorCommand } from './commands/doctor';
import { configCommand } from './commands/config';
import { toolsCommand } from './commands/tools';
import { projectCommand } from './commands/project';
import { scheduleCommand } from './commands/schedule';
import { devicesCommand } from './commands/devices';
import { securityCommand } from './commands/security';
import { memoryCommand } from './commands/memory';
import { knowledgeCommand } from './commands/knowledge';
import { learnCommand } from './commands/learn';
import { approvalsCommand } from './commands/approvals';
import { devserverCommand } from './commands/devserver';
import { processesCommand } from './commands/processes';
import { tasksList } from './commands/tasks';
import { voiceCommand, wakeCommand } from './commands/voice';
import { modelCommand } from './commands/model';
import { aiCommand } from './commands/ai';

export interface ShellOptions {
  /** `chat` keeps one session across natural-language turns. */
  mode?: 'interactive' | 'chat';
  approvals?: 'ask' | 'yes' | 'no';
}

/** Shared router for the CLI shell. */
const shellPipeline = new RequestPipeline();

/**
 * Everything typed in the shell that is not a built-in command goes here.
 *
 * The rule from the spec: NEVER answer "Unknown command" for ordinary
 * language. Non-workflow intents go to the real AI model with conversation
 * history; workflow intents (project/security/tool) go through the agent.
 */
async function handleConversation(
  runtime: BYAIRuntime,
  line: string,
  history: ChatTurn[],
  mode: 'interactive' | 'chat'
): Promise<void> {
  // ---- Phase 72 gate: local questions are answered before the model is even
  // probed, with zero latency and no dependency on the runtime's AI engine.
  const localDecision = shellPipeline.classify({ text: line });
  if (localDecision.category === 'FAST_LOCAL') {
    const local = shellPipeline.solveLocal(line);
    if (local) {
      console.log(`\nBY AI: ${local.answer}\n`);
      history.push({ role: 'user', content: line });
      history.push({ role: 'assistant', content: local.answer });
      while (history.length > 24) history.splice(0, 2);
      return;
    }
  }

  const connected = await runtime.connectAgent();
  const provider = runtime.aiProviderResolution ? (await runtime.aiProviderResolution()).provider : null;

  const engine = new ConversationalEngine({
    provider: provider ?? (undefined as never),
    history,
    maxHistoryTurns: 12,
    buildContext: () => `Workspace root: ${runtime.config.workspaceRoot}`,
  });

  // Knowledge + memory retrieval feeds the answer (real retrieval, honest warnings).
  let retrieval;
  try {
    retrieval = await runtime.retrieveAgentContext(line, runtime.localUserId);
  } catch {
    retrieval = undefined;
  }

  const result = await engine.handle(line, { retrieval });

  if (result.route.toolWorkflow) {
    // A real workflow: run through the agent (plan + tools + approvals).
    const runner = runtime.agent ?? new AgentRunner({} as never);
    if (runtime.agent) {
      runtime.agentMode = result.route.mode;
      await runAgentTask(runtime, line, { sessionId: mode === 'chat' ? undefined : undefined });
    } else {
      console.log(`BY AI (route: ${result.route.intent}) — the agent is unavailable right now. Reason: ${connected.reason ?? 'unknown'}`);
    }
    return;
  }

  if (result.error || !result.answer) {
    // Honest failure: explain what is missing and how to fix it.
    const ai = await runtime.aiStatus();
    console.log('\nLOCAL AI IS NOT READY — your question reached BY AI, but no AI engine could answer it.');
    console.log(`Router       : ${result.intent} (${result.routeReason})`);
    console.log(`Active engine: ${ai.activeKind} — ${ai.activeReason}`);
    console.log('\nWhat to do next:');
    const lm = ai.localModel;
    if (!lm.running) {
      console.log('  1. Start the local model server:   byai model start');
      console.log('     (Ollama must be installed — check with: byai model status)');
    } else if (lm.models.length === 0) {
      console.log('  1. Download a model:               byai model pull qwen2.5:0.5b');
    } else {
      console.log('  1. Test the local model:           byai model test');
    }
    console.log('  2. Verify with a real answer:      byai model test');
    console.log(`\nEngine detail: ${lm.detail}`);
    return;
  }

  console.log(`\nBY AI: ${result.answer}\n`);
  history.push({ role: 'user', content: line });
  history.push({ role: 'assistant', content: result.answer });
  while (history.length > 24) history.splice(0, 2);
}

/**
 * `byai` (interactive) / `byai chat` — the primary local interface. One
 * shared runtime instance, real commands, and natural-language tasks that run
 * through the installed BY AI agent with visible plans and approvals.
 */
export async function runShell(opts: ShellOptions = {}): Promise<void> {
  const mode = opts.mode ?? 'interactive';
  const chatHistory: ChatTurn[] = [];

  await withRuntime(async (runtime: BYAIRuntime) => {
    console.log(shellHeader(runtime));
    printShellHelp();

    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      prompt: 'BY AI > ',
    });

    let shellAlive = true;
    const close = (code: number) => {
      shellAlive = false;
      console.log('\nShutting down BY AI LAB...');
      rl.close();
      process.exitCode = code;
    };

    // Single choke point for prompting: an async handler can outlive the
    // interface, and `rl.prompt()` on a closed readline is a fatal throw.
    const promptIfOpen = (): void => {
      if (!shellAlive) return;
      try {
        rl.prompt();
      } catch {
        shellAlive = false;
      }
    };

    // readline closes itself on EOF / Ctrl+D / a closed stdin *without* going
    // through `close()`. Without this listener `shellAlive` stayed true, so the
    // prompt at the end of an async line handler ran against a dead interface
    // and killed the whole shell with ERR_USE_AFTER_CLOSE.
    rl.on('close', () => {
      shellAlive = false;
    });

    rl.on('SIGINT', () => close(0));

    rl.on('line', async (raw) => {
      const line = raw.trim();
      if (!line) {
        promptIfOpen();
        return;
      }
      const argv = line.split(/\s+/);
      const cmd = argv[0].toLowerCase();

      switch (cmd) {
        case 'exit':
        case 'quit':
        case 'bye': {
          console.log('BY AI LAB stopped.');
          shellAlive = false;
          rl.close();
          return;
        }
        case 'help':
        case '?':
          console.log(helpText());
          break;
        case 'status':
        case 's':
          await statusCommand(runtime);
          break;
        case 'doctor':
        case 'd':
          await doctorCommand(runtime);
          break;
        case 'config':
          await configCommand(runtime, toArgs('config', argv.slice(1)));
          break;
        case 'tools':
          await toolsCommand(runtime);
          break;
        case 'project':
          await projectCommand(runtime, toArgs('project', argv.slice(1)));
          break;
        case 'schedule':
        case 'jobs':
          await scheduleCommand(runtime, toArgs('schedule', argv.slice(1)));
          break;
        case 'tasks':
          await tasksList(runtime, toArgs('tasks', argv.slice(1)));
          break;
        case 'devices':
          await devicesCommand(runtime, toArgs('devices', argv.slice(1)));
          break;
        case 'security':
          await securityCommand(runtime, toArgs('security', argv.slice(1)));
          break;
        case 'memory':
          await memoryCommand(runtime, toArgs('memory', argv.slice(1)));
          break;
        case 'knowledge':
        case 'know':
          await knowledgeCommand(runtime, toArgs('knowledge', argv.slice(1)));
          break;
        case 'learn':
          await learnCommand(runtime, toArgs('learn', argv.slice(1)));
          break;
        case 'approvals':
          await approvalsCommand(runtime, toArgs('approvals', argv.slice(1)));
          break;
        case 'devserver':
        case 'dev':
          await devserverCommand(runtime, toArgs('devserver', argv.slice(1)));
          break;
        case 'processes':
        case 'ps':
          await processesCommand(runtime, toArgs('processes', argv.slice(1)));
          break;
        case 'voice':
          await voiceCommand(runtime, toArgs('voice', argv.slice(1)));
          break;
        case 'wake':
          await wakeCommand(runtime, toArgs('wake', argv.slice(1)));
          break;
        case 'model':
        case 'models':
          await modelCommand(runtime, toArgs('model', argv.slice(1)));
          break;
        case 'ai':
          await aiCommand(runtime, toArgs('ai', argv.slice(1)));
          break;
        case 'version':
        case '-v':
          console.log(`byai v1.0.0`);
          break;
        default: {
          // Not a built-in command: this is ordinary language. Route it.
          try {
            await handleConversation(runtime, line, chatHistory, mode);
          } catch (err) {
            console.error(`BY AI error: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
      // An async line handler may outlive a user-typed `exit` or a piped EOF;
      // never prompt a closed interface (that crashes the shell with
      // ERR_USE_AFTER_CLOSE).
      promptIfOpen();
    });
  });
}

function shellHeader(runtime: BYAIRuntime): string {
  return [
    box('BY AI LAB', [
      'LOCAL AI AGENT RUNTIME',
    ]),
    banner(),
    `Workspace: ${runtime.config.workspaceRoot}`,
    `Watching port 3000? No. BY AI never touches BY HOMIE's port.`,
  ].join('\n');
}

function printShellHelp(): void {
  console.log('\nType "help" for commands, or ask in plain language (e.g. "create a project called demo").\n');
}

/** Rebuild a ParsedArgs-shaped object with flags preserved. */
function toArgs(command: string, tokens: string[]): { command: string; positional: string[]; flags: Map<string, string | boolean> } {
  const positional: string[] = [];
  const flags = new Map<string, string | boolean>();
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t.startsWith('--')) {
      const eq = t.indexOf('=');
      if (eq !== -1) {
        flags.set(t.slice(2, eq), t.slice(eq + 1));
      } else {
        const next = tokens[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags.set(t.slice(2), next);
          i += 1;
        } else {
          flags.set(t.slice(2), true);
        }
      }
    } else {
      positional.push(t);
    }
    i += 1;
  }
  return { command, positional, flags };
}