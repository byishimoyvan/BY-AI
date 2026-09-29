export interface ParsedArgs {
  command: string;
  positional: string[];
  flags: Map<string, string | boolean>;
}

/**
 * Minimal argv parser for `byai [command] [args] --flag value` /
 * `--flag=value`. Subcommands are treated as positional tokens.
 */
export function parseArgs(argv: string[]): ParsedArgs {
  const command = argv[0] ?? '';
  const positional: string[] = [];
  const flags = new Map<string, string | boolean>();

  let i = 1;
  while (i < argv.length) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags.set(token.slice(2, eq), token.slice(eq + 1));
      } else {
        const name = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags.set(name, next);
          i += 1;
        } else {
          flags.set(name, true);
        }
      }
    } else if (token.startsWith('-') && token.length > 1) {
      flags.set(token.slice(1), nextValue(argv, i));
      if (flags.get(token.slice(1)) !== true) i += 1;
    } else {
      positional.push(token);
    }
    i += 1;
  }

  return { command, positional, flags };
}

function nextValue(argv: string[], i: number): string | boolean {
  const next = argv[i + 1];
  if (next !== undefined && !next.startsWith('-')) return next;
  return true;
}

export function flagString(args: ParsedArgs, name: string): string | undefined {
  const v = args.flags.get(name);
  return typeof v === 'string' ? v : undefined;
}

export function flagBool(args: ParsedArgs, name: string): boolean {
  const v = args.flags.get(name);
  return typeof v === 'string' ? v === 'true' : (v as boolean) === true;
}

export function positional(args: ParsedArgs, index: number): string | undefined {
  return args.positional[index];
}

export function requirePositional(args: ParsedArgs, index: number, what: string): string {
  const value = args.positional[index];
  if (!value) throw new CliUsageError(`Missing required argument: ${what}`);
  return value;
}

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}