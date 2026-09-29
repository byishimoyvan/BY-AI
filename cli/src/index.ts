import { withRuntime, banner } from './bootstrap';
import { helpText } from './ui';
import { parseArgs, CliUsageError, flagString } from './args';
import { statusCommand } from './commands/status';
import { aiCommand } from './commands/ai';
import { modelCommand } from './commands/model';
import { voiceCommand, wakeCommand } from './commands/voice';
import { companionCommand } from './commands/companion';
import { mobileCommand } from './commands/mobile';
import { pairCommand } from './commands/pair';
import { doctorCommand } from './commands/doctor';
import { desktopCommand } from './commands/desktop';
import { configCommand } from './commands/config';
import { approvalsCommand } from './commands/approvals';
import { projectCommand } from './commands/project';
import { scheduleCommand } from './commands/schedule';
import { devicesCommand } from './commands/devices';
import { securityCommand } from './commands/security';
import { devserverCommand } from './commands/devserver';
import { processesCommand } from './commands/processes';
import { terminalCommand } from './commands/terminal';
import { askCommand } from './commands/ask';
import { toolsCommand } from './commands/tools';
import { memoryCommand } from './commands/memory';
import { knowledgeCommand } from './commands/knowledge';
import { learnCommand } from './commands/learn';
import { teachCommand } from './commands/teach';
import { tasksList } from './commands/tasks';
import { agentCommand } from './commands/agent';
import { startCommand, stopCommand } from './commands/startstop';
import { systemCommand } from './commands/system';
import { servicesCommand } from './commands/services';
import { networkCommand } from './commands/network';
import { auditCommand } from './commands/audit';
import { runShell } from './shell';

const VERSION = '1.0.0';

/**
 * `byai` entry point.
 *
 * - A bare `byai` opens the interactive shell (`BY AI > `) with one shared
 *   runtime instance.
 * - Every other command runs against the SAME runtime instance for its
 *   lifetime and then disposes cleanly.
 * - `start`/`stop` own the background daemon; they force-exit the parent
 *   so the launcher never hangs on lingering handles.
 */
async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const name = args.command;

  switch (name) {
    case '':
      await runShell();
      return;

    case 'help':
      console.log(banner());
      console.log(helpText());
      return;

    case 'version':
      console.log(`byai v${VERSION}`);
      return;

    case 'shell':
    case 'chat':
      await runShell({ mode: name === 'chat' ? 'chat' : 'interactive' });
      return;

    case 'status':
      await withRuntime((r) => statusCommand(r));
      return;

    case 'ai':
      await withRuntime((r) => aiCommand(r, args));
      return;

    case 'model':
    case 'models':
      await withRuntime((r) => modelCommand(r, args));
      return;

    case 'voice':
      await withRuntime((r) => voiceCommand(r, args));
      return;

    case 'wake':
      await withRuntime((r) => wakeCommand(r, args));
      return;

    case 'companion':
    case 'phone':
      // `companionCommand` takes the subcommand tokens themselves, so hand it
      // `positional`. Passing the ParsedArgs object made `const [sub] = args`
      // throw "args is not iterable" and broke every companion command.
      await withRuntime((r) => companionCommand(r, args.positional));
      return;

    case 'mobile':
      await withRuntime((r) => mobileCommand(r, args.positional));
      return;

    case 'pair':
      // `byai pair` — create a single-use pairing code for a new phone.
      await withRuntime((r) => pairCommand(r));
      return;

    case 'doctor':
      await withRuntime((r) => doctorCommand(r));
      return;

    case 'desktop':
    case 'gui':
      // The desktop window is its own OS process and owns its own runtime
      // instance, so this branch deliberately does not go through
      // withRuntime(): it must not boot a second runtime in the CLI process.
      await desktopCommand(args);
      return;

    case 'config':
      await withRuntime((r) => configCommand(r, args));
      return;

    case 'approvals':
      await withRuntime((r) => approvalsCommand(r, args));
      return;

    case 'project':
      await withRuntime((r) => projectCommand(r, args));
      return;

    case 'schedule':
    case 'jobs':
      await withRuntime((r) => scheduleCommand(r, args));
      return;

    case 'devices':
      await withRuntime((r) => devicesCommand(r, args));
      return;

    case 'security':
      await withRuntime((r) => securityCommand(r, args));
      return;

    case 'devserver':
      await withRuntime((r) => devserverCommand(r, args));
      return;

    case 'processes':
    case 'ps':
      await withRuntime((r) => processesCommand(r, args));
      return;

    case 'process':
      await withRuntime((r) => processesCommand(r, args));
      return;

    case 'services':
    case 'service':
      await withRuntime((r) => servicesCommand(r, args));
      return;

    case 'network':
    case 'net':
      await withRuntime((r) => networkCommand(r, args));
      return;

    case 'audit':
      await withRuntime((r) => auditCommand(r, args));
      return;

    case 'system':
      await withRuntime((r) => systemCommand(r, args));
      return;

    case 'terminal':
      await withRuntime((r) => terminalCommand(r, args));
      return;

    case 'tools':
      await withRuntime((r) => toolsCommand(r));
      return;

    case 'memory':
      await withRuntime((r) => memoryCommand(r, args));
      return;

    case 'knowledge':
      await withRuntime((r) => knowledgeCommand(r, args));
      return;

    case 'learn': {
      const bgFlag = args.flags.get('background');
      const background = bgFlag === true || typeof bgFlag === 'string';
      if (background) {
        const rest = args.positional;
        if (rest.length === 0) throw new CliUsageError('learn --background requires a target: byai learn dir c:\\path --background');
        const collection = typeof args.flags.get('collection') === 'string' ? (args.flags.get('collection') as string) : undefined;
        const { submitLearnJob } = await import('./background');
        const job = await submitLearnJob(rest, collection);
        console.log(`Background learn job ${job.id.slice(0, 8)} queued.`);
        console.log(`${job.goal}`);
        console.log('Monitored by: byai tasks background');
        return;
      }
      await withRuntime((r) => learnCommand(r, args));
      return;
    }

    case 'teach':
      await withRuntime((r) => teachCommand(r, args));
      return;

    case 'tasks':
      await withRuntime((r) => tasksList(r, args));
      return;

    case 'agent':
      await withRuntime((r) => agentCommand(r, args));
      return;

    case 'run':
    case 'ask': {
      const bgFlag = args.flags.get('background');
      const background = bgFlag === true || typeof bgFlag === 'string';
      let goal = args.positional.join(' ').trim();
      if (background && typeof bgFlag === 'string' && !bgFlag.startsWith('--') && !goal) {
        goal = bgFlag.trim();
      }
      if (background) {
        if (!goal) throw new CliUsageError('run --background requires a goal: byai run --background "fix the linter"');
        const mode = (flagString(args, 'mode') ?? 'GENERAL').toUpperCase();
        const { submitBackgroundJob } = await import('./background');
        const job = await submitBackgroundJob(goal, mode);
        console.log(`Background job ${job.id.slice(0, 8)} queued.`);
        console.log(`  goal: ${goal}`);
        console.log('Monitored by: byai tasks background');
        return;
      }
      await withRuntime((r) => askCommand(r, args));
      return;
    }

    case 'start':
      await startCommand();
      process.exit(process.exitCode || 0);
      return;

    case 'stop':
      await stopCommand();
      process.exit(process.exitCode || 0);
      return;

    default:
      console.error(`Unknown command: ${name}`);
      console.error(`Run 'byai help' for usage, or run 'byai' alone for the interactive shell.`);
      process.exitCode = 2;
  }
}

main().catch((err) => {
  if (err instanceof CliUsageError) {
    console.error(`Usage error: ${err.message}`);
    console.error('Run `byai help` for commands.');
    process.exitCode = 2;
  } else {
    console.error('byai failed:', err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
});