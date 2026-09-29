import { marked } from 'marked';
import DOMPurify from 'dompurify';

const ALLOWED_TAGS = [
  'p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote',
  'ul', 'ol', 'li', 'a', 'hr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'span', 'div', 'img', 'sup', 'sub',
];

const ALLOWED_ATTR = ['href', 'title', 'alt', 'src', 'class', 'colspan', 'rowspan', 'align', 'start'];

marked.setOptions({ gfm: true, breaks: true });

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  const el = node as Element;

  if (el.tagName === 'A') {
    const href = el.getAttribute('href') ?? '';
    if (/^https?:\/\//i.test(href)) {
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer nofollow');
    } else {
      el.removeAttribute('href');
    }
  }

  if (el.tagName === 'IMG') {
    const src = el.getAttribute('src') ?? '';
    // CSP allows only 'self' and data:. A remote image would silently fail, so
    // keep the alt text instead of leaving a broken placeholder.
    if (!src.startsWith('data:')) {
      const alt = el.getAttribute('alt') ?? '';
      el.parentNode?.replaceChild(document.createTextNode(alt), el);
    }
  }
});

export function renderMarkdown(text: string): string {
  const raw = marked.parse(text, { async: false }) as string;
  return DOMPurify.sanitize(raw, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
}

function copyText(text: string): void {
  const done = (ok: boolean): void => {
    const btn = document.querySelector<HTMLButtonElement>('.code-copy');
    if (btn) btn.textContent = ok ? 'Copied' : 'Failed';
    if (ok) window.setTimeout(() => { if (btn) btn.textContent = 'Copy'; }, 1400);
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => done(true), () => done(false));
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  done(ok);
}

export function enhanceCodeBlocks(root: HTMLElement): void {
  root.querySelectorAll('pre').forEach((pre) => {
    if (pre.parentElement?.classList.contains('codeblock')) return;
    const code = pre.querySelector('code');
    const source = (code?.textContent ?? pre.textContent ?? '').replace(/\n$/, '');
    const lang = /language-([\w+#.-]+)/.exec(code?.className ?? '')?.[1] ?? '';

    const wrap = document.createElement('div');
    wrap.className = 'codeblock';
    const bar = document.createElement('div');
    bar.className = 'codebar';
    const tag = document.createElement('span');
    tag.className = 'codelang';
    tag.textContent = lang || 'code';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'code-copy';
    btn.textContent = 'Copy';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      copyText(source);
    });
    bar.appendChild(tag);
    bar.appendChild(btn);
    wrap.appendChild(bar);

    // The <pre> must be swapped for the wrapper BEFORE it is moved inside it,
    // otherwise this appends a node to its own descendant and throws
    // HierarchyRequestError.
    const parent = pre.parentNode;
    if (!parent) return;
    parent.replaceChild(wrap, pre);
    wrap.appendChild(pre);
  });
}

export function applyMarkdown(el: HTMLElement, text: string): void {
  el.innerHTML = renderMarkdown(text);
  enhanceCodeBlocks(el);
}
