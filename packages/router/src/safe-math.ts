/**
 * SafeMath - a restricted arithmetic evaluator.
 *
 * SECURITY: this module NEVER calls eval() or Function(). The spec is explicit
 * that arbitrary user input must never be handed to a JavaScript evaluator. A
 * hand-written shunting-yard parser + RPN evaluator handles the arithmetic a
 * person actually types into a chat box, and nothing else.
 *
 * Supported: + - * / % ^, unary minus/plus, parentheses, and a small allow-list
 * of functions (sqrt, abs, round, floor, ceil, min, max, pow). Everything not in
 * the grammar is a PARSE ERROR, which the router turns into a normal AI request
 * rather than an unsafe evaluation.
 */

export type MathErrorCode =
  | 'EMPTY'
  | 'PARSE_ERROR'
  | 'UNSUPPORTED'
  | 'DIVISION_BY_ZERO'
  | 'NOT_FINITE'
  | 'TOO_COMPLEX';

export class MathError extends Error {
  constructor(readonly code: MathErrorCode, message: string) {
    super(message);
    this.name = 'MathError';
  }
}

type TokenType = 'number' | 'op' | 'lparen' | 'rparen' | 'name' | 'comma' | 'unary';

interface Token {
  type: TokenType;
  value: string;
  num?: number;
}

const OPERATORS: Record<string, { precedence: number; rightAssoc: boolean; arity: 2 }> = {
  '+': { precedence: 1, rightAssoc: false, arity: 2 },
  '-': { precedence: 1, rightAssoc: false, arity: 2 },
  '*': { precedence: 2, rightAssoc: false, arity: 2 },
  '/': { precedence: 2, rightAssoc: false, arity: 2 },
  '%': { precedence: 2, rightAssoc: false, arity: 2 },
  '^': { precedence: 3, rightAssoc: true, arity: 2 },
};

/** Allow-listed functions. Nothing outside this map can ever be called. */
const FUNCTIONS: Record<string, { arity: number; fn: (args: number[]) => number }> = {
  sqrt: { arity: 1, fn: (a) => Math.sqrt(a[0]) },
  abs: { arity: 1, fn: (a) => Math.abs(a[0]) },
  round: { arity: 1, fn: (a) => Math.round(a[0]) },
  floor: { arity: 1, fn: (a) => Math.floor(a[0]) },
  ceil: { arity: 1, fn: (a) => Math.ceil(a[0]) },
  min: { arity: 2, fn: (a) => Math.min(a[0], a[1]) },
  max: { arity: 2, fn: (a) => Math.max(a[0], a[1]) },
  pow: { arity: 2, fn: (a) => Math.pow(a[0], a[1]) },
};

const CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
};

const MAX_LENGTH = 200;
const MAX_TOKENS = 128;

/** Normalizes unicode operators and thousands separators into ASCII. */
export function normalizeExpression(input: string): string {
  return (
    input
      .replace(/[×✕✖]/g, '*')
      .replace(/[÷]/g, '/')
      .replace(/[−–—]/g, '-')
      .replace(/[，]/g, ',')
      .replace(/[（]/g, '(')
      .replace(/[）]/g, ')')
      .replace(/[％]/g, '%')
      // "√81" means "sqrt(81)" - a bare radical sign is a call, not a prefix.
      .replace(/√\s*\(/g, 'sqrt(')
      .replace(/√\s*(-?[\d.]+)/g, (_m, num: string) => `sqrt(${num})`)
      .replace(/√/g, 'sqrt')
      .replace(/,/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

function tokenize(input: string): Token[] {
  if (input.length > MAX_LENGTH) throw new MathError('TOO_COMPLEX', 'Expression is too long.');
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (ch === ' ') {
      i += 1;
      continue;
    }

    if (ch >= '0' && ch <= '9') {
      let j = i;
      while (j < input.length && /[0-9.]/.test(input[j])) j += 1;
      const raw = input.slice(i, j);
      if ((raw.match(/\./g) ?? []).length > 1) {
        throw new MathError('PARSE_ERROR', `Malformed number: ${raw}`);
      }
      const num = Number(raw);
      if (!Number.isFinite(num)) throw new MathError('PARSE_ERROR', `Malformed number: ${raw}`);
      tokens.push({ type: 'number', value: raw, num });
      i = j;
      continue;
    }

    if (/[a-z]/i.test(ch)) {
      let j = i;
      while (j < input.length && /[a-z0-9_]/i.test(input[j])) j += 1;
      tokens.push({ type: 'name', value: input.slice(i, j).toLowerCase() });
      i = j;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'lparen', value: ch });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', value: ch });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma', value: ch });
      i += 1;
      continue;
    }
    if (ch in OPERATORS) {
      // A '+'/'-' in operand position is a UNARY sign, not a binary operator.
      // "5 + 3" is addition; "-5 + 3" and "3 * -2" start a negative operand.
      const previous = tokens[tokens.length - 1];
      const inOperandPosition =
        !previous ||
        previous.type === 'op' ||
        previous.type === 'unary' ||
        previous.type === 'lparen' ||
        previous.type === 'comma';
      if (inOperandPosition && (ch === '-' || ch === '+')) {
        tokens.push({ type: 'unary', value: ch === '-' ? 'neg' : 'pos' });
      } else {
        tokens.push({ type: 'op', value: ch });
      }
      i += 1;
      continue;
    }
    // '*' spelled out is common: "5 times 3" is not supported, but "2 x 3" is
    // handled by the caller before tokenizing.
    throw new MathError('UNSUPPORTED', `Unsupported character: ${ch}`);
  }

  if (tokens.length === 0) throw new MathError('EMPTY', 'No expression found.');
  if (tokens.length > MAX_TOKENS) throw new MathError('TOO_COMPLEX', 'Expression is too complex.');
  return tokens;
}

type RPNItem =
  | { kind: 'num'; value: number }
  | { kind: 'op'; value: string }
  | { kind: 'unary'; value: 'neg' | 'pos' }
  | { kind: 'fn'; value: string; arity: number };

/** Shunting-yard: infix tokens to reverse polish notation. */
function toRpn(tokens: Token[]): RPNItem[] {
  const output: RPNItem[] = [];
  const stack: Token[] = [];

  for (const token of tokens) {
    if (token.type === 'number') {
      output.push({ kind: 'num', value: token.num as number });
      continue;
    }

    // Unary signs are right-associative and bind tightest (after '^'), so a
    // second sign is simply stacked on top: "--5" becomes 5 neg neg.
    if (token.type === 'unary') {
      stack.push(token);
      continue;
    }

    if (token.type === 'name') {
      const fn = FUNCTIONS[token.value];
      if (fn) {
        stack.push(token);
        continue;
      }
      if (token.value in CONSTANTS) {
        output.push({ kind: 'num', value: CONSTANTS[token.value] });
        continue;
      }
      throw new MathError('UNSUPPORTED', `Unknown name: ${token.value}`);
    }

    if (token.type === 'op') {
      const info = OPERATORS[token.value];
      while (stack.length) {
        const top = stack[stack.length - 1];
        if (top.type === 'op') {
          const topInfo = OPERATORS[top.value];
          if (
            topInfo.precedence > info.precedence ||
            (topInfo.precedence === info.precedence && !info.rightAssoc)
          ) {
            output.push({ kind: 'op', value: top.value });
            stack.pop();
            continue;
          }
        } else if (top.type === 'unary') {
          // Unary signs bind tighter than everything except '^', so a pending
          // unary must be emitted before this binary operator.
          if (token.value !== '^') {
            output.push({ kind: 'unary', value: top.value as 'neg' | 'pos' });
            stack.pop();
            continue;
          }
        }
        break;
      }
      stack.push(token);
      continue;
    }

    if (token.type === 'lparen') {
      stack.push(token);
      continue;
    }

    if (token.type === 'comma') {
      while (stack.length && stack[stack.length - 1].type !== 'lparen') {
        const top = stack.pop() as Token;
        if (top.type === 'op') output.push({ kind: 'op', value: top.value });
        else if (top.type === 'unary') output.push({ kind: 'unary', value: top.value as 'neg' | 'pos' });
      }
      if (!stack.length) throw new MathError('PARSE_ERROR', 'Misplaced comma.');
      continue;
    }

    if (token.type === 'rparen') {
      let found = false;
      while (stack.length) {
        const top = stack.pop() as Token;
        if (top.type === 'lparen') {
          found = true;
          break;
        }
        if (top.type === 'op') output.push({ kind: 'op', value: top.value });
        else if (top.type === 'unary') output.push({ kind: 'unary', value: top.value as 'neg' | 'pos' });
      }
      if (!found) throw new MathError('PARSE_ERROR', 'Unbalanced parentheses.');
      const top = stack[stack.length - 1];
      if (top && top.type === 'name') {
        const fn = FUNCTIONS[top.value];
        stack.pop();
        if (fn) output.push({ kind: 'fn', value: top.value, arity: fn.arity });
      }
    }
  }

  while (stack.length) {
    const top = stack.pop() as Token;
    if (top.type === 'lparen') throw new MathError('PARSE_ERROR', 'Unbalanced parentheses.');
    if (top.type === 'op') output.push({ kind: 'op', value: top.value });
    else if (top.type === 'unary') output.push({ kind: 'unary', value: top.value as 'neg' | 'pos' });
    else if (top.type === 'name') {
      const fn = FUNCTIONS[top.value];
      if (fn) output.push({ kind: 'fn', value: top.value, arity: fn.arity });
    }
  }

  return output;
}

function evaluateRpn(rpn: RPNItem[]): number {
  const stack: number[] = [];

  for (const item of rpn) {
    if (item.kind === 'num') {
      stack.push(item.value);
      continue;
    }
    if (item.kind === 'op') {
      if (stack.length < 2) throw new MathError('PARSE_ERROR', 'Incomplete expression.');
      const b = stack.pop() as number;
      const a = stack.pop() as number;
      stack.push(applyOperator(item.value, a, b));
      continue;
    }
    if (item.kind === 'unary') {
      if (stack.length < 1) throw new MathError('PARSE_ERROR', 'Incomplete expression.');
      const a = stack.pop() as number;
      stack.push(item.value === 'neg' ? -a : a);
      continue;
    }
    if (stack.length < item.arity) throw new MathError('PARSE_ERROR', 'Incomplete function call.');
    const args: number[] = [];
    for (let i = 0; i < item.arity; i += 1) args.unshift(stack.pop() as number);
    stack.push(FUNCTIONS[item.value].fn(args));
  }

  if (stack.length !== 1) throw new MathError('PARSE_ERROR', 'Incomplete expression.');
  const result = stack[0];
  if (!Number.isFinite(result)) throw new MathError('NOT_FINITE', 'Result is not a finite number.');
  return result;
}

function applyOperator(op: string, a: number, b: number): number {
  switch (op) {
    case '+':
      return a + b;
    case '-':
      return a - b;
    case '*':
      return a * b;
    case '/':
      if (b === 0) throw new MathError('DIVISION_BY_ZERO', 'Cannot divide by zero.');
      return a / b;
    case '%':
      if (b === 0) throw new MathError('DIVISION_BY_ZERO', 'Cannot divide by zero.');
      return a % b;
    case '^':
      return Math.pow(a, b);
    default:
      throw new MathError('UNSUPPORTED', `Unsupported operator: ${op}`);
  }
}

/** Evaluates an arithmetic expression, or throws a typed MathError. */
export function evaluateExpression(input: string): number {
  const normalized = normalizeExpression(input);
  return evaluateRpn(toRpn(tokenize(normalized)));
}

/** Non-throwing form. `ok: false` means "route this to the AI instead". */
export function tryEvaluate(
  input: string
): { ok: true; value: number } | { ok: false; code: MathErrorCode; reason: string } {
  try {
    return { ok: true, value: evaluateExpression(input) };
  } catch (err) {
    if (err instanceof MathError) return { ok: false, code: err.code, reason: err.message };
    return { ok: false, code: 'PARSE_ERROR', reason: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Renders a result without floating-point noise: 50 not 50.000000000000007.
 * Very large or very small magnitudes keep significant digits instead.
 */
export function formatNumber(value: number): string {
  if (Number.isInteger(value) && Math.abs(value) < 1e15) return String(value);
  if (Math.abs(value) < 1e-10 || Math.abs(value) >= 1e15) return value.toExponential(6).replace(/e\+?/, 'e');
  const rounded = Number(value.toPrecision(12));
  return String(rounded);
}

const WORD_OPERATORS: Array<[RegExp, string]> = [
  [/\bplus\b/gi, '+'],
  [/\bminus\b/gi, '-'],
  [/\bminus\b/gi, '-'],
  [/\btimes\b/gi, '*'],
  [/\bmultiplied by\b/gi, '*'],
  [/\bdivided by\b/gi, '/'],
  [/\bover\b/gi, '/'],
  [/\bmodulo\b/gi, '%'],
  [/\bmod\b/gi, '%'],
  [/\bto the power of\b/gi, '^'],
  [/\braised to\b/gi, '^'],
];

/** Rewrites spoken math into symbols, e.g. "5 plus 3" -> "5 + 3". */
export function normalizeSpokenMath(input: string): string {
  let out = input;
  for (const [re, sym] of WORD_OPERATORS) out = out.replace(re, ` ${sym} `);
  return out;
}
