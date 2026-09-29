import { describe, it, expect } from 'vitest';
import { parseArgs, flagString, flagBool, requirePositional, CliUsageError } from './args';
import { renderTable } from './ui';

describe('parseArgs', () => {
  it('parses command, positionals and flags', () => {
    const args = parseArgs(['project', 'create', 'hello-by', '--template', 'node', '--description=x']);
    expect(args.command).toBe('project');
    expect(args.positional).toEqual(['create', 'hello-by']);
    expect(flagString(args, 'template')).toBe('node');
    expect(flagString(args, 'description')).toBe('x');
  });

  it('supports boolean flags and = syntax', () => {
    const args = parseArgs(['devserver', 'start', 'app', '--port=3210', '--yes']);
    expect(flagString(args, 'port')).toBe('3210');
    expect(flagBool(args, 'yes')).toBe(true);
  });

  it('supports short flags', () => {
    const args = parseArgs(['ask', 'hi', '-f']);
    expect(flagBool(args, 'f')).toBe(true);
  });

  it('requirePositional validates required arguments', () => {
    const args = parseArgs(['project', 'create']);
    expect(() => requirePositional(args, 1, 'name')).toThrow(CliUsageError);
  });
});

describe('render', () => {
  it('renders a table without truncating header width', () => {
    const table = renderTable(['id', 'long column name'], [['1', 'a'], ['22', 'bb']]);
    expect(table).toContain('long column name');
    expect(table).toContain('22');
  });
});