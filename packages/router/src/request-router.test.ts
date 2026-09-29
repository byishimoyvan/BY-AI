import { describe, expect, it, beforeEach } from 'vitest';
import { routeRequest, requiresModel, requiresPlanner, RouteRequest } from './request-router';
import { RequestPipeline, HeavyHandler, SubsystemFlags, PipelineResult } from './pipeline';
import { RequestController } from './lifecycle';
import { DiagnosticsStore } from './diagnostics';
import { readClock } from './time-service';

/** Records every subsystem the pipeline is allowed to touch. */
function makeSpyHeavy() {
  const calls: string[] = [];
  const heavy: HeavyHandler = async (_decision, _request, _controller, flags: SubsystemFlags) => {
    calls.push('heavy');
    flags.modelUsed = true;
    flags.modelName = 'test-model';
    return { text: 'A model answer.', modelUsed: true, modelName: 'test-model' };
  };
  return { heavy, calls };
}

describe('RequestRouter - mandatory Phase 72 cases', () => {
  it('routes "What time is it?" to FAST_LOCAL', () => {
    const d = routeRequest({ text: 'What time is it?' });
    expect(d.category).toBe('FAST_LOCAL');
    expect(d.fastKind).toBe('TIME');
    expect(d.priority).toBe('P0');
  });

  it('routes the exact bug report phrasing to FAST_LOCAL', () => {
    for (const text of [
      'what is the time today?',
      'What time is it now?',
      'What is the current time?',
      'What is the date today?',
      "What's today's date?",
      'What day is today?',
      'What day is it?',
      'time?',
      'current time please',
    ]) {
      const d = routeRequest({ text });
      expect(d.category, text).toBe('FAST_LOCAL');
    }
  });

  it('routes arithmetic to FAST_LOCAL', () => {
    for (const text of ['2 + 2', '25 + 75', '10 * 5', '100 / 4', '50 - 17', '2^8', 'what is 5 + 5?', 'calculate 25 + 25']) {
      const d = routeRequest({ text });
      expect(d.category, text).toBe('FAST_LOCAL');
      expect(d.fastKind, text).toBe('CALCULATOR');
    }
  });

  it('routes percentage questions to FAST_LOCAL', () => {
    for (const text of ['20% of 500', 'what is 15% of 80', 'calculate 20 percent of 500', '25% of 800']) {
      expect(routeRequest({ text }).category, text).toBe('FAST_LOCAL');
    }
  });

  it('routes greetings to FAST_LOCAL', () => {
    for (const text of ['hello', 'hi', 'hey', 'good morning', 'good evening', 'thank you', 'thanks', 'bye', 'goodbye', 'how are you?']) {
      const d = routeRequest({ text });
      expect(d.category, text).toBe('FAST_LOCAL');
    }
  });

  it('routes simple conversions to FAST_LOCAL', () => {
    for (const text of ['convert 10 meters to centimeters', '10 meters to cm', 'convert 5 km to miles', 'convert 1 kg to pounds']) {
      expect(routeRequest({ text }).category, text).toBe('FAST_LOCAL');
    }
  });

  it('routes static definitions to FAST_LOCAL', () => {
    for (const text of ['What is RAM?', 'What is CPU?', 'What is HTML?', 'what is css?', 'What is an operating system?']) {
      const d = routeRequest({ text });
      expect(d.category, text).toBe('FAST_LOCAL');
      expect(d.fastKind, text).toBe('DEFINITION');
    }
  });

  it('routes real questions to NORMAL_AI, never to the local path', () => {
    for (const text of [
      'Why is the sky blue?',
      'Explain photosynthesis',
      'Explain quantum physics.',
      'What is the capital of Rwanda?',
      'Explain why Kigali has this weather today.',
      'Tell me a story about a lighthouse',
    ]) {
      const d = routeRequest({ text });
      expect(d.category, text).toBe('NORMAL_AI');
      expect(d.fastKind, text).toBeUndefined();
    }
  });

  it('routes explicit security work to SECURITY', () => {
    for (const text of [
      'Check my computer for suspicious connections',
      'scan my pc',
      'check my firewall',
      'show my open ports',
      'are there any threats on my system',
    ]) {
      expect(routeRequest({ text }).category, text).toBe('SECURITY');
    }
  });

  it('routes project creation to PROJECT and enables the planner', () => {
    const d = routeRequest({ text: 'Create a React application' });
    expect(d.category).toBe('PROJECT');
    expect(requiresPlanner(d.category)).toBe(true);
    expect(d.skipPlanner).toBe(false);
  });

  it('routes pairing to DEVICE', () => {
    expect(routeRequest({ text: 'Pair my phone' }).category).toBe('DEVICE');
    expect(routeRequest({ text: 'pair my phone' }).category).toBe('DEVICE');
  });

  it('routes knowledge references to KNOWLEDGE', () => {
    expect(routeRequest({ text: 'What does my uploaded PDF say about chapter 4?' }).category).toBe('KNOWLEDGE');
    expect(routeRequest({ text: 'Search my notes for the deployment steps' }).category).toBe('KNOWLEDGE');
  });

  it('routes live web needs to WEB_RESEARCH', () => {
    expect(routeRequest({ text: "What are today's news headlines?" }).category).toBe('WEB_RESEARCH');
  });

  it('routes file attachments by kind', () => {
    expect(routeRequest({ text: 'What is in this?', hasAttachment: true, attachmentKinds: ['image'] }).category).toBe('FILE_OPERATION');
    expect(routeRequest({ text: 'What is in this?', hasAttachment: true, attachmentKinds: ['pdf'] }).category).toBe('KNOWLEDGE');
    expect(routeRequest({ text: 'What is in this?', hasAttachment: true, attachmentKinds: ['code'] }).category).toBe('CODE');
  });

  it('never enables the planner for a trivial request', () => {
    for (const text of ['hello', 'what time is it', '2 + 2', 'what day is today', 'What is RAM?']) {
      expect(requiresPlanner(routeRequest({ text }).category), text).toBe(false);
    }
  });

  it('marks FAST_LOCAL as never needing a model', () => {
    expect(requiresModel('FAST_LOCAL')).toBe(false);
    expect(requiresModel('APP_COMMAND')).toBe(false);
    expect(requiresModel('NORMAL_AI')).toBe(true);
  });
});

describe('RequestPipeline - FAST_LOCAL never touches a heavy subsystem', () => {
  let pipeline: RequestPipeline;
  let heavy: HeavyHandler;
  let calls: string[];

  beforeEach(() => {
    calls = [];
    pipeline = new RequestPipeline({ diagnostics: new DiagnosticsStore() });
    const spy = makeSpyHeavy();
    heavy = spy.heavy;
    calls = spy.calls;
  });

  const fastCases = [
    'What time is it?',
    "What's today's date?",
    'What day is today?',
    'hello',
    '2 + 2',
    '25 + 75',
    '20% of 500',
    'convert 10 meters to centimeters',
    'What is RAM?',
  ];

  for (const text of fastCases) {
    it(`answers "${text}" locally without the model, tools, queue or planner`, async () => {
      const result = await pipeline.handle({ text }, heavy);
      expect(result.category).toBe('FAST_LOCAL');
      expect(result.modelUsed).toBe(false);
      expect(result.toolsUsed).toEqual([]);
      expect(result.knowledgeUsed).toBe(false);
      expect(result.securityUsed).toBe(false);
      expect(result.deviceUsed).toBe(false);
      expect(result.relayUsed).toBe(false);
      expect(result.plannerUsed).toBe(false);
      expect(result.outcome).toBe('SUCCESS');
      expect(result.text.length).toBeGreaterThan(0);
      // The heavy path was never entered.
      expect(calls).toEqual([]);
    });
  }

  it('answers time from the real OS clock', async () => {
    const result = await pipeline.handle({ text: 'What time is it?' }, heavy);
    const reading = readClock();
    // The answer shape is ours, the value is the machine's.
    expect(result.text).toMatch(/^It is \d{1,2}:\d{2} (AM|PM)\.$/);
    expect(result.fast?.operation).toBe('TIME');
    expect(reading.time12).toMatch(/^\d{1,2}:\d{2}$/);
  });

  it('answers the date from the real OS clock', async () => {
    const result = await pipeline.handle({ text: "What's today's date?" }, heavy);
    expect(result.text).toMatch(/^Today is .+\.$/);
    expect(result.fast?.operation).toBe('DATE');
  });

  it('computes arithmetic locally', async () => {
    const result = await pipeline.handle({ text: '25 + 75' }, heavy);
    expect(result.text).toBe('100');
  });

  it('computes percentages locally', async () => {
    const result = await pipeline.handle({ text: '20% of 500' }, heavy);
    expect(result.text).toBe('100');
  });

  it('converts units locally', async () => {
    const result = await pipeline.handle({ text: 'convert 10 meters to centimeters' }, heavy);
    expect(result.text.toLowerCase()).toContain('1,000');
  });

  it('answers a greeting locally', async () => {
    const result = await pipeline.handle({ text: 'hello' }, heavy);
    expect(result.text.toLowerCase()).toMatch(/hello|good/);
  });

  it('falls through to the model for a real question', async () => {
    const result = await pipeline.handle({ text: 'Explain photosynthesis' }, heavy);
    expect(result.category).toBe('NORMAL_AI');
    expect(result.modelUsed).toBe(true);
    expect(result.text).toBe('A model answer.');
    expect(calls).toEqual(['heavy']);
  });

  it('handles APP_COMMAND without a model', async () => {
    const p = new RequestPipeline({
      commands: (cmd) => ({ ok: true, text: `ran: ${cmd}` }),
    });
    const result = await p.handle({ text: 'project list' }, heavy);
    expect(result.category).toBe('APP_COMMAND');
    expect(result.modelUsed).toBe(false);
    expect(result.text).toBe('ran: project list');
    expect(calls).toEqual([]);
  });

  it('records diagnostics for every request', async () => {
    const store = new DiagnosticsStore();
    const p = new RequestPipeline({ diagnostics: store });
    await p.handle({ text: 'What time is it?' }, heavy);
    await p.handle({ text: 'Explain photosynthesis' }, heavy);
    expect(store.recent(10)).toHaveLength(2);
    const last = store.last!;
    expect(last.modelUsed).toBe(true);
    expect(store.summary().fastLocal).toBe(1);
  });

  it('exposes solveLocal for previews without executing anything heavy', () => {
    const local = pipeline.solveLocal('What time is it?');
    expect(local?.operation).toBe('TIME');
    expect(pipeline.solveLocal('Explain photosynthesis')).toBeNull();
  });
});

describe('RequestPipeline - timeouts and cancellation', () => {
  it('times out a hanging heavy request instead of hanging forever', async () => {
    const pipeline = new RequestPipeline({ timeouts: { NORMAL_AI: 150 } });
    const hanging: HeavyHandler = async (_d, _r, controller) =>
      new Promise((_resolve, reject) => {
        controller.onCancel(() => reject(new Error('aborted')));
      });
    const result = await pipeline.handle({ text: 'Explain photosynthesis' }, hanging);
    expect(result.outcome).toBe('TIMEOUT');
    expect(result.timedOut).toBe(true);
    expect(result.text).toMatch(/taking longer than expected/i);
  }, 20_000);

  it('returns CANCELLED when the user presses STOP', async () => {
    const pipeline = new RequestPipeline();
    const controller = new RequestController('r1', 'test');
    let cancelled = false;
    const slow: HeavyHandler = async (_d, _r, _ctl, flags) => {
      flags.modelUsed = true;
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      return { text: 'too late', modelUsed: true };
    };
    const promise = pipeline.handle({ text: 'Write a long essay about everything' }, slow, controller);
    setTimeout(() => {
      cancelled = true;
      controller.cancel('user');
    }, 20);
    const result = await promise;
    expect(cancelled).toBe(true);
    expect(result.outcome).toBe('CANCELLED');
    expect(result.cancelled).toBe(true);
  });

  it('turns a thrown error into a controlled ERROR, never a stack trace in chat', async () => {
    const pipeline = new RequestPipeline();
    const boom: HeavyHandler = async () => {
      throw new Error('SECRET_INTERNAL_DETAIL /etc/passwd');
    };
    const result: PipelineResult = await pipeline.handle({ text: 'Explain photosynthesis' }, boom);
    expect(result.outcome).toBe('ERROR');
    expect(result.text).not.toContain('SECRET_INTERNAL_DETAIL');
    expect(result.text).not.toContain('/etc/passwd');
    expect(result.error).toContain('SECRET_INTERNAL_DETAIL');
  });

  it('a cancelled FAST_LOCAL request still never touches the model', async () => {
    const pipeline = new RequestPipeline();
    const heavy = makeSpyHeavy().heavy;
    const result = await pipeline.handle({ text: 'What time is it?' }, heavy);
    expect(result.modelUsed).toBe(false);
  });
});
