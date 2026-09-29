import readline from 'readline';

/** Ask a yes/no question on the terminal. Returns true for y/yes. */
export function confirm(question: string, defaultValue = false): Promise<boolean> {
  return new Promise((resolve) => {
    // Ensure a previously closed prompt never leaves stdin paused: without this,
    // a second (or later) approval in the same command never receives its input
    // when stdin is piped, silently stalling the run.
    process.stdin.resume();
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const hint = defaultValue ? '(Y/n)' : '(y/N)';
    rl.question(`${question} ${hint} `, (answer) => {
      rl.close();
      const a = answer.trim().toLowerCase();
      if (!a) return resolve(defaultValue);
      resolve(a === 'y' || a === 'yes');
    });
  });
}

export function askLine(question: string): Promise<string> {
  return new Promise((resolve) => {
    process.stdin.resume();
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`${question} `, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

/** Non-interactive safe default when stdin is not a TTY. */
export function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY);
}