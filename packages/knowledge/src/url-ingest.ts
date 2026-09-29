import { ExtractError, extractTextFromBuffer } from './extract';

/**
 * URL ingestion: downloads a single page (no crawling), extracts its readable
 * text and reports what happened honestly. Guards against SSRF (private /
 * loopback / link-local hosts), enforces size and time limits, and honours
 * robots.txt when it is reachable.
 */

export interface UrlIngestResult {
  text: string;
  type: string;
  finalUrl: string;
  contentType: string | null;
  title: string | null;
  status: number;
  truncated: boolean;
  notes: string[];
}

const USER_AGENT = 'BY-AI-Lab-KnowledgeBot/1.0';
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 2_000_000;

export class UrlIngestError extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message);
    this.name = 'UrlIngestError';
  }
}

const BLOCKED_HOST_PATTERNS: RegExp[] = [
  /^localhost$/i,
  /^127\./,
  /^0\.0\.0\.0$/,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^\[?::1\]?$/,
  /\.local$/i,
  /\.internal$/i,
  /\.localhost$/i,
];

export function isBlockedHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '');
  return BLOCKED_HOST_PATTERNS.some((re) => re.test(h));
}

export function validateUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new UrlIngestError('INVALID_URL', `'${raw}' is not a valid URL.`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new UrlIngestError('UNSUPPORTED_PROTOCOL', `Only http/https URLs are supported (got ${u.protocol || 'none'}).`);
  }
  if (isBlockedHost(u.hostname)) {
    throw new UrlIngestError('BLOCKED_HOST', `Refusing to fetch internal address '${u.hostname}'.`);
  }
  return u;
}

async function robotsAllows(url: URL): Promise<boolean | 'unavailable'> {
  try {
    const robotsUrl = `${url.protocol}//${url.host}/robots.txt`;
    const res = await fetch(robotsUrl, {
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      headers: { 'user-agent': USER_AGENT },
    });
    if (!res.ok) return 'unavailable';
    const body = await res.text();
    const rules = parseRobots(body, USER_AGENT);
    return checkPath(url.pathname, rules);
  } catch {
    return 'unavailable';
  }
}

interface RobotsRule {
  allow: boolean;
  path: string;
}

function parseRobots(body: string, userAgent: string): RobotsRule[] {
  const groups: RobotsRule[] = [];
  let applies = false;
  for (const line of body.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const [rawField, ...rest] = t.split(':');
    const field = rawField.toLowerCase().trim();
    const value = rest.join(':').trim();
    if (field === 'user-agent') {
      applies = value === '*' || userAgent.toLowerCase().includes(value.toLowerCase());
    } else if (applies && field === 'disallow') {
      groups.push({ allow: false, path: value || '/' });
    } else if (applies && field === 'allow') {
      groups.push({ allow: true, path: value || '/' });
    }
  }
  return groups;
}

function checkPath(pathname: string, rules: RobotsRule[]): boolean {
  let allowed = true;
  let bestLen = -1;
  for (const r of rules) {
    if (!r.path) continue;
    const pattern = r.path.replace(/\*/g, '.*');
    let re: RegExp;
    try {
      re = new RegExp(`^${pattern}`);
    } catch {
      continue;
    }
    if (re.test(pathname)) {
      if (r.path.length > bestLen) {
        bestLen = r.path.length;
        allowed = r.allow;
      }
    }
  }
  return allowed;
}

export async function fetchUrl(
  raw: string,
  opts: { timeoutMs?: number; maxBytes?: number; skipRobots?: boolean } = {}
): Promise<UrlIngestResult> {
  const url = validateUrl(raw);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const notes: string[] = [];

  if (!opts.skipRobots) {
    const allowed = await robotsAllows(url);
    if (allowed === false) {
      throw new UrlIngestError('ROBOTS_DISALLOWED', `robots.txt on ${url.host} disallows fetching ${url.pathname}.`);
    }
    if (allowed === 'unavailable') notes.push('robots.txt unavailable — fetched anyway.');
  }

  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,text/plain,application/pdf,application/xhtml+xml,*/*' },
      redirect: 'follow',
    });
  } catch (e) {
    throw new UrlIngestError('FETCH_FAILED', `Could not fetch ${url.toString()}: ${(e as Error).message}`);
  }

  if (!res.ok) {
    throw new UrlIngestError('HTTP_ERROR', `${url.toString()} responded ${res.status} ${res.statusText}.`);
  }

  const contentType = res.headers.get('content-type');
  const finalUrl = res.url || url.toString();

  const reader = res.body?.getReader();
  let bytes: Uint8Array;
  if (reader) {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let truncated = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.length;
        if (total > maxBytes) {
          chunks.push(value.subarray(0, Math.max(0, maxBytes - (total - value.length))));
          truncated = true;
          break;
        }
        chunks.push(value);
      }
    }
    const joined = Buffer.concat(chunks.map((c) => Buffer.from(c)));
    bytes = new Uint8Array(joined);
    const buf = Buffer.from(bytes);
    const isHtml = (contentType ?? '').includes('html') || (contentType ?? '').includes('xml') || !contentType;
    if (isHtml) {
      if (truncated) notes.push('Download truncated at size limit.');
      const extracted = extractHtml(buf.toString('utf-8'));
      return {
        text: extracted.text,
        type: 'html',
        finalUrl,
        contentType,
        title: extracted.title,
        status: res.status,
        truncated,
        notes: notes.filter((n): n is string => Boolean(n)),
      };
    }
    const name = new URL(finalUrl).pathname.split('/').pop() ?? 'download';
    try {
      const r = extractTextFromBuffer(buf, name, contentType);
      return {
        text: r.text,
        type: r.type,
        finalUrl,
        contentType,
        title: null,
        status: res.status,
        truncated,
        notes: notes.filter((n): n is string => Boolean(n)),
      };
    } catch (e) {
      if (e instanceof ExtractError) {
        throw new UrlIngestError('UNSUPPORTED_CONTENT', `${e.message} (content-type: ${contentType ?? 'unknown'}).`);
      }
      throw e;
    }
  }

  const text = await res.text();
  const isHtml = (contentType ?? '').includes('html') || text.trimStart().toLowerCase().startsWith('<!doctype html') || text.trimStart().toLowerCase().startsWith('<html');
  if (isHtml) {
    const extracted = extractHtml(text);
    return {
      text: extracted.text,
      type: 'html',
      finalUrl,
      contentType,
      title: extracted.title,
      status: res.status,
      truncated: false,
      notes: notes.filter((n): n is string => Boolean(n)),
    };
  }
  return {
    text,
    type: 'text',
    finalUrl,
    contentType,
    title: null,
    status: res.status,
    truncated: false,
    notes: notes.filter((n): n is string => Boolean(n)),
  };
}

const HTML_DROP_TAGS = /<(script|style|noscript|template|svg|nav|footer|aside|form|button)[\s\S]*?<\/\1>/gi;
const HTML_BLOCK_TAGS = /<\/?(p|div|section|article|h[1-6]|li|tr|br|hr)\b[^>]*>/gi;

export function extractHtml(html: string): { text: string; title: string | null } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1]).trim() : null;

  let s = html.replace(HTML_DROP_TAGS, ' ');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(HTML_BLOCK_TAGS, '\n');
  s = s.replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s);

  const lines = s
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  let text = lines.join('\n').trim();

  if (text.length > 0) {
    const paragraphs = text.split('\n');
    const meaningful = paragraphs.filter((p) => p.length > 40 || paragraphs.length <= 10);
    if (meaningful.length > 0) text = meaningful.join('\n');
  }

  return { text, title };
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}