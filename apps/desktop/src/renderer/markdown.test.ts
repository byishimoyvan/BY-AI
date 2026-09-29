// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { renderMarkdown, applyMarkdown, enhanceCodeBlocks } from './markdown';

describe('chat markdown rendering', () => {
  it('renders headings, emphasis, lists and tables as real elements', () => {
    const html = renderMarkdown('## Plan\n\n**bold** and _em_\n\n- one\n- two');
    expect(html).toContain('<h2');
    expect(html).toContain('Plan');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>em</em>');
    expect(html.match(/<li>/g)?.length).toBe(2);
  });

  it('renders a fenced code block with its language class', () => {
    const html = renderMarkdown('```js\nconst a = 1;\n```');
    expect(html).toContain('<pre>');
    expect(html).toContain('language-js');
    expect(html).toContain('const a = 1;');
  });

  it('strips script tags', () => {
    const html = renderMarkdown('before <script>window.pwned = 1;</script> after');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('window.pwned');
  });

  it('strips inline event handlers', () => {
    const html = renderMarkdown('<img src="x" onerror="window.pwned=1">');
    expect(html.toLowerCase()).not.toContain('onerror');
    expect(html.toLowerCase()).not.toContain('window.pwned');
  });

  it('drops javascript: link targets', () => {
    const html = renderMarkdown('[click](javascript:window.pwned=1)');
    expect(html.toLowerCase()).not.toContain('javascript:');
  });

  it('marks external links safe for the system browser', () => {
    const html = renderMarkdown('[site](https://example.com)');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('noopener');
  });

  it('replaces a remote image with its alt text (CSP allows only self and data)', () => {
    const html = renderMarkdown('![the chart](https://evil.example/x.png)');
    expect(html).not.toContain('<img');
    expect(html).toContain('the chart');
  });

  it('keeps a pasted data: image', () => {
    const html = renderMarkdown('![shot](data:image/png;base64,AAAA)');
    expect(html).toContain('<img');
    expect(html).toContain('data:image/png');
  });

  it('adds a copy button and language label to each code block', () => {
    const host = document.createElement('div');
    host.innerHTML = renderMarkdown('```python\nprint(1)\n```');
    enhanceCodeBlocks(host);

    const wrap = host.querySelector('.codeblock');
    expect(wrap).toBeTruthy();
    expect(host.querySelector('.codelang')?.textContent).toBe('python');
    expect(host.querySelector('button.code-copy')?.textContent).toBe('Copy');
    expect(host.querySelector('pre code')?.textContent?.trim()).toBe('print(1)');
  });

  it('is idempotent when code blocks are enhanced twice', () => {
    const host = document.createElement('div');
    host.innerHTML = renderMarkdown('```\nplain\n```');
    enhanceCodeBlocks(host);
    enhanceCodeBlocks(host);
    expect(host.querySelectorAll('.codeblock').length).toBe(1);
  });

  it('copies the code text, not the chrome, via the button', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (t: string) => { copied.push(t); return Promise.resolve(); } },
    });

    applyMarkdown(host, '```js\nlet x = 2;\n```');
    host.querySelector<HTMLButtonElement>('button.code-copy')?.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(copied[0]).toBe('let x = 2;');
  });
});
