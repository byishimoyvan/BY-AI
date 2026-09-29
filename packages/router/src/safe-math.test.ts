import { describe, expect, it } from 'vitest';
import {
  evaluateExpression,
  tryEvaluate,
  formatNumber,
  normalizeExpression,
  MathError,
} from './safe-math';

describe('SafeMath', () => {
  it('adds, subtracts, multiplies and divides', () => {
    expect(evaluateExpression('2 + 2')).toBe(4);
    expect(evaluateExpression('50 - 17')).toBe(33);
    expect(evaluateExpression('10 * 5')).toBe(50);
    expect(evaluateExpression('100 / 4')).toBe(25);
  });

  it('respects precedence and parentheses', () => {
    expect(evaluateExpression('2 + 3 * 4')).toBe(14);
    expect(evaluateExpression('(2 + 3) * 4')).toBe(20);
    expect(evaluateExpression('2 * (3 + 4) / 2')).toBe(7);
  });

  it('evaluates powers and the allow-listed functions', () => {
    expect(evaluateExpression('2^8')).toBe(256);
    expect(evaluateExpression('sqrt(144)')).toBe(12);
    expect(evaluateExpression('sqrt(144) + 1')).toBe(13);
    expect(evaluateExpression('abs(-5)')).toBe(5);
    expect(evaluateExpression('round(2.6)')).toBe(3);
    expect(evaluateExpression('min(3, 5)')).toBe(3);
    expect(evaluateExpression('max(3, 5)')).toBe(5);
    expect(evaluateExpression('pow(2, 10)')).toBe(1024);
  });

  it('handles unary minus and nested unary', () => {
    expect(evaluateExpression('-5 + 8')).toBe(3);
    expect(evaluateExpression('--5')).toBe(5);
    expect(evaluateExpression('-sqrt(9)')).toBe(-3);
  });

  it('supports constants', () => {
    expect(evaluateExpression('pi')).toBeCloseTo(Math.PI, 10);
    expect(evaluateExpression('e')).toBeCloseTo(Math.E, 10);
  });

  it('normalizes unicode operators and commas', () => {
    expect(evaluateExpression(normalizeExpression('1,000 + 5'))).toBe(1005);
    expect(evaluateExpression(normalizeExpression('6 × 7'))).toBe(42);
    expect(evaluateExpression(normalizeExpression('84 ÷ 2'))).toBe(42);
    expect(evaluateExpression(normalizeExpression('√81'))).toBe(9);
  });

  // ---- security: the evaluator must never execute arbitrary code ----------

  it('REFUSES arbitrary code instead of evaluating it', () => {
    const attacks = [
      'process.exit(1)',
      'require("fs")',
      'globalThis',
      'constructor',
      '__proto__',
      'fetch("http://evil")',
      'while(true){}',
      'eval(1)',
      'this',
      'alert(1)',
      'a=>a',
      '1;2',
      '() => {}',
    ];
    for (const attack of attacks) {
      const result = tryEvaluate(attack);
      expect(result.ok, `${attack} must not be evaluated`).toBe(false);
    }
  });

  it('rejects unknown function names', () => {
    expect(tryEvaluate('exec(1)').ok).toBe(false);
    expect(tryEvaluate('Function(1)').ok).toBe(false);
    expect(tryEvaluate('cos(1)').ok).toBe(false);
  });

  it('reports typed errors for malformed input', () => {
    expect(() => evaluateExpression('2 +')).toThrow(MathError);
    expect(() => evaluateExpression('(2 + 3')).toThrow(MathError);
    expect(() => evaluateExpression('2 + 3)')).toThrow(MathError);
    expect(() => evaluateExpression('1 / 0')).toThrow(/divide by zero/i);
    expect(() => evaluateExpression('')).toThrow(MathError);
  });

  it('rejects absurdly long or complex expressions', () => {
    const long = Array.from({ length: 200 }, () => '1+').join('') + '1';
    expect(tryEvaluate(long).ok).toBe(false);
    expect(tryEvaluate('1'.repeat(400)).ok).toBe(false);
  });

  it('returns a typed failure rather than throwing', () => {
    const r = tryEvaluate('2 +');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('PARSE_ERROR');
  });

  it('formats results without floating point noise', () => {
    expect(formatNumber(50)).toBe('50');
    expect(formatNumber(0.1 + 0.2)).toBe('0.3');
    expect(formatNumber(1 / 3)).toBe('0.333333333333');
  });
});
