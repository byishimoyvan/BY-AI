import { describe, it, expect } from 'vitest';
import { classifyRequest, attachmentKinds } from '../src/classify';

describe('task classifier', () => {
  it('keeps fast local requests local-only', () => {
    const p = classifyRequest({ text: 'what time is it?', category: 'FAST_LOCAL' });
    expect(p.localOnly).toBe(true);
    expect(p.taskType).toBe('LOCAL_COMMAND');
  });

  it('refines general requests into useful task types', () => {
    expect(classifyRequest({ text: 'summarize this article', category: 'NORMAL_AI' }).taskType).toBe('SUMMARIZATION');
    expect(classifyRequest({ text: 'translate to French', category: 'NORMAL_AI' }).taskType).toBe('TRANSLATION');
    expect(classifyRequest({ text: 'write a poem', category: 'NORMAL_AI' }).taskType).toBe('WRITING');
    expect(classifyRequest({ text: 'think deeply about this problem', category: 'NORMAL_AI' }).taskType).toBe('REASONING');
    expect(classifyRequest({ text: 'hello', category: 'NORMAL_AI' }).taskType).toBe('GENERAL_CHAT');
  });

  it('routes code and reasoning requirements', () => {
    const coding = classifyRequest({ text: 'fix this javascript bug', category: 'CODE' });
    expect(coding.requiresCoding).toBe(true);
    expect(coding.taskType).toBe('DEBUGGING');
    const review = classifyRequest({ text: 'review this code', category: 'CODE' });
    expect(review.taskType).toBe('CODE_REVIEW');
    const think = classifyRequest({ text: 'think carefully: why does 0.1+0.2 fail', category: 'NORMAL_AI' });
    expect(think.requiresReasoning).toBe(true);
  });

  it('knowledge requests need embeddings', () => {
    const p = classifyRequest({ text: 'search my documents for recursion', category: 'KNOWLEDGE' });
    expect(p.requiresKnowledge).toBe(true);
    expect(p.requiresEmbeddings).toBe(true);
    expect(p.taskType).toBe('KNOWLEDGE_SEARCH');
  });

  it('image attachments require vision', () => {
    const p = classifyRequest({
      text: 'what is in this image?',
      category: 'NORMAL_AI',
      attachments: [{ name: 'photo.png', kind: 'png' }],
    });
    expect(p.requiresVision).toBe(true);
    expect(p.taskType).toBe('OCR');
  });

  it('pdf attachments route to PDF_ANALYSIS', () => {
    const p = classifyRequest({
      text: 'find chapter 4',
      category: 'FILE_OPERATION',
      attachments: [{ name: 'guide.pdf', kind: 'pdf' }],
    });
    expect(p.taskType).toBe('PDF_ANALYSIS');
  });

  it('code attachments route to coding', () => {
    const p = classifyRequest({
      text: 'what does this do',
      category: 'NORMAL_AI',
      attachments: [{ name: 'app.ts', kind: 'ts' }],
    });
    expect(p.requiresCoding).toBe(true);
  });

  it('scores complexity honestly', () => {
    expect(classifyRequest({ text: 'hi', category: 'NORMAL_AI' }).complexity).toBe('LOW');
    expect(classifyRequest({ text: 'explain the architecture of a distributed monorepo', category: 'COMPLEX_AGENT' }).complexity).toBe('HIGH');
  });

  it('exposes attachment kinds for routing decisions', () => {
    expect(attachmentKinds([{ name: 'a.pdf', kind: 'pdf' }, { name: 'b.PNG', kind: 'png' }])).toEqual(['pdf', 'png']);
  });
});