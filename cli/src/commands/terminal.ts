import readline from 'readline';
import { BYAIRuntime, TerminalCommandError } from '@by-ai-lab/runtime';
import { classifyCommand, ShellKind } from '@by-ai-lab/security';
import { CliUsageError, ParsedArgs, flagString } from '../args';
import { confirm, isInteractive } from '../repl';

/**
 * Controlled terminal. Every command is classified with CommandPolicy; SAFE
 * commands run directly, DANGEROUS/unknown commands pause for APPROVE/REJECT,
 * BLOCKED commands are refused. Runs inside the authorized workspace.
 * --shell powershell|cmd|default picks the interpreter for the session.
 */
export async function terminalCommand(runtime: BYAIRuntime, args: ParsedArgs): Promise<void> {
  const shell = shellKindOf(runtime, args);
  if (args.positional.length > 0) {
    await runOnce(runtime, shell, args.positional.join(' '), args.flags.get('yes') != null);
    return;
  }
  await interactive(runtime, shell);
}

function shellKindOf(runtime: BYAIRuntime, args: ParsedArgs): ShellKind {
  const raw = flagString(args, 'shell');
  if (!raw || raw === 'default') return runtime.config.defaultShell;
  const normalized = raw.toLowerCase();
  if (normalized === 'powershell') return 'powershell';
  if (normalized === 'cmd') return 'cmd';
  throw new CliUsageError('terminal --shell must be one of: powershell | cmd | default');
}

async function runOnce(runtime: BYAIRuntime, shell: ShellKind, command: string, yes: boolean): Promise<void> {
  const { category, reason } = classifyCommand(command, shell);
  if (category === 'BLOCKED') {
    console.error(`BLOCKED: ${reason ?? command}`);
    throw new TerminalCommandError('COMMAND_BLOCKED', reason ?? 'Blocked by CommandPolicy.');
  }
  if (category !== 'SAFE' && !yes) {
    console.log(`Command classified: ${category}`);
    console.log('Run again with --yes to approve it (or use interactive `byai terminal`).');
    return;
  }
  const result = await runtime.terminalFor(shell).execute(
    { command, cwd: runtime.config.workspaceRoot, reason: 'byai terminal single-shot' },
    async () => 'APPROVED'
  );
  process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.exitCode !== 0) process.exitCode = result.exitCode ?? 1;
}

async function interactive(runtime: BYAIRuntime, shell: ShellKind): Promise<void> {
  if (!isInteractive()) {
    console.log('No TTY available. Pass a command: byai terminal "<command>" [--yes]');
    return;
  }

  console.log(`BY AI controlled terminal (shell: ${shell})`);
  console.log('  SAFE commands run directly; others ask for APPROVE/REJECT; BLOCKED are refused.');
  console.log('  Type exit / quit to leave.');
  console.log('');

  const terminal = runtime.terminalFor(shell);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'byai> ' });
  rl.prompt();

  rl.on('line', async (line) => {
    const command = line.trim();
    if (!command) {
      rl.prompt();
      return;
    }
    if (['exit', 'quit', 'q'].includes(command.toLowerCase())) {
      rl.close();
      return;
    }
    try {
      const { category } = classifyCommand(command, shell);
      if (category === 'BLOCKED') {
        console.log('  [BLOCKED by CommandPolicy]');
        rl.prompt();
        return;
      }
      const result = await terminal.execute(
        { command, cwd: runtime.config.workspaceRoot, reason: 'interactive terminal session' },
        async (approval) => {
          console.log('');
          console.log(`  APPROVAL REQUESTED (${approval.risk.toUpperCase()}) for command: ${command}`);
          const approved = await confirm('  Approve?', false);
          return approved ? 'APPROVED' : 'REJECTED';
        }
      );
      if (result.stdout) process.stdout.write(result.stdout.endsWith('\n') ? result.stdout : result.stdout + '\n');
      if (result.stderr) process.stdout.write(result.stderr.endsWith('\n') ? result.stderr : result.stderr + '\n');
      if (result.timedOut) console.log('  [timed out]');
      if (result.warn && result.approved) console.log('  [warn] dangerous command ran with approval');
    } catch (err) {
      if (err instanceof TerminalCommandError) {
        console.log(`  [${err.code}] ${err.message}`);
      } else {
        console.log(`  [error] ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    rl.prompt();
  });

  rl.on('close', () => {
    console.log('Exiting controlled terminal.');
  });
}