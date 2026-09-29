import { describe, expect, it } from 'vitest';
import { routeUserMessage } from './intent-router';

describe('AIRequestRouter (phase 10)', () => {
  // The critical spec rule: ordinary language defaults to GENERAL_CHAT.
  const generalCases = [
    'Hello',
    'Hi BY AI',
    'How are you?',
    'What is artificial intelligence?',
    'What is the capital of Rwanda?',
    'Explain gravity.',
    'Explain photosynthesis.',
    'Tell me something interesting.',
    'Can you help me?',
    'Why is the sky blue?',
    'What is a firewall?',
    'How can I check my firewall?',
    'Who created Python?',
    'Write a story about a dragon.', // writing intent, still conversational
  ];
  for (const text of generalCases) {
    it(`routes to a conversational (non-tool) intent: "${text}"`, () => {
      const d = routeUserMessage(text);
      expect(d.toolWorkflow).toBe(false);
      expect(['GENERAL_CHAT', 'QUESTION', 'MATH', 'WRITING', 'TRANSLATION', 'CODING']).toContain(d.intent);
    });
  }

  it('never says an ordinary question is a tool workflow', () => {
    // Part 54: "What is a firewall?" must NOT become a SECURITY_TASK.
    expect(routeUserMessage('What is a firewall?').intent).toBe('QUESTION');
    expect(routeUserMessage('How do I create a project?').toolWorkflow).toBe(false);
  });

  it('routes explicit project creation to PROJECT_TASK with tool workflow', () => {
    const d = routeUserMessage('Create a project called demo.');
    expect(d.intent).toBe('PROJECT_TASK');
    expect(d.toolWorkflow).toBe(true);
    expect(d.mode).toBe('DEVELOPER');
  });

  it('routes explicit security scans to SECURITY_TASK', () => {
    const d = routeUserMessage('Check my PC security.');
    expect(d.intent).toBe('SECURITY_TASK');
    expect(d.toolWorkflow).toBe(true);
    expect(d.mode).toBe('SECURITY');
  });

  it('routes math questions to MATH without tools', () => {
    expect(routeUserMessage('Solve 2x + 5 = 15').intent).toBe('MATH');
    expect(routeUserMessage('25 × 17').intent).toBe('MATH');
    expect(routeUserMessage('What is 15% of 80?').intent).toBe('MATH');
    expect(routeUserMessage('solve 3x - 2y = 17 and 4x + 6y = -8').toolWorkflow).toBe(false);
  });

  it('routes coding questions to CODING without tools', () => {
    expect(routeUserMessage('Write a Python program that calculates the average of numbers.').intent).toBe('CODING');
    expect(routeUserMessage('Fix this JavaScript.').intent).toBe('CODING');
  });

  it('routes attachments to file/image analysis', () => {
    expect(routeUserMessage('Explain this.', true).intent).toBe('FILE_ANALYSIS');
    expect(routeUserMessage('Summarize this.', true).intent).toBe('FILE_ANALYSIS');
    expect(routeUserMessage('What is in this image?', true).intent).toBe('IMAGE_ANALYSIS');
  });

  it('treats greetings as GENERAL_CHAT', () => {
    expect(routeUserMessage('hello').intent).toBe('GENERAL_CHAT');
    expect(routeUserMessage('thanks').intent).toBe('GENERAL_CHAT');
  });
});
