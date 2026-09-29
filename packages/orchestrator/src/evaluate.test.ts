import { describe, it, expect } from 'vitest';
import { evaluateResponse } from '../src/evaluate';

describe('result evaluator (routing signals only)', () => {
  it('flags empty responses as FAILED', () => {
    expect(evaluateResponse('  ').confidence).toBe('FAILED');
    expect(evaluateResponse('').kind).toBe('empty');
  });

  it('flags refusals as LOW / unsupported', () => {
    const e = evaluateResponse("I'm sorry, I cannot help with that.");
    expect(e.confidence).toBe('LOW');
    expect(e.kind).toBe('unsupported');
  });

  it('flags explicit model errors as FAILED', () => {
    const e = evaluateResponse('Serving error: model context overflow');
    expect(e.confidence).toBe('FAILED');
    expect(e.kind).toBe('tool-failure');
  });

  it('flags too-short answers as LOW', () => {
    expect(evaluateResponse('ok', { expectedOutputLength: 'long' }).confidence).toBe('LOW');
  });

  it('a usable response is MEDIUM at minimum (never fabricated HIGH)', () => {
    const e = evaluateResponse('Photosynthesis converts light, water and CO2 into glucose and oxygen.', { expectedOutputLength: 'short' });
    expect(e.confidence).toBe('MEDIUM');
    expect(e.kind).toBe('good');
  });

  it('timeouts and cancellations are FAILED regardless of text', () => {
    expect(evaluateResponse('partial answer', { timedOut: true }).kind).toBe('timeout');
    expect(evaluateResponse('', { cancelled: true }).kind).toBe('incomplete');
  });
});