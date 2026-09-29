import { describe, expect, it } from 'vitest';
import { extractPdfTextWithPages } from './extract';
import { prepareSource } from './ingest';
import zlib from 'zlib';

/**
 * Builds a tiny real PDF where each page's content stream is a separate
 * FlateDecode stream referenced from its /Type /Page object — the same
 * structure the extractor must parse in production.
 */
function buildPdf(pages: string[]): Buffer {
  const objects: string[] = [];
  const pageObjNums: number[] = [];
  let next = 1;
  const contentIds: number[] = [];
  for (const text of pages) {
    const stream = zlib.deflateSync(Buffer.from(`BT (${text}) Tj ET`, 'latin1')).toString('latin1');
    const contentId = next++;
    const contentObj = `${contentId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj`;
    objects.push(contentObj);
    contentIds.push(contentId);
  }
  for (const contentId of contentIds) {
    const pageId = next++;
    pageObjNums.push(pageId);
    objects.push(`${pageId} 0 obj\n<< /Type /Page /Parent 99 0 R /Contents ${contentId} 0 R >>\nendobj`);
  }
  const head = '%PDF-1.4\n';
  const body = objects.join('\n');
  return Buffer.from(head + body, 'latin1');
}

describe('phase 9: page-aware PDF extraction', () => {
  it('extracts per-page text and preserves real page order', () => {
    const buf = buildPdf(['alpha on page one', 'beta on page two', 'gamma on page three']);
    const { text, pages } = extractPdfTextWithPages(buf);
    expect(pages).toEqual(['alpha on page one', 'beta on page two', 'gamma on page three']);
    expect(text).toContain('alpha');
    expect(text).toContain('gamma');
  });

  it('reports NO pages when the page tree cannot be mapped (never invents numbers)', () => {
    const { pages } = extractPdfTextWithPages(Buffer.from('not a structured pdf'));
    expect(pages).toBeUndefined();
  });

  it('attaches real page numbers to chunks via prepareSource', async () => {
    const pages = ['word '.repeat(30) + 'PAGEONE', 'second page content '.repeat(10)];
    const content = pages.join('\n');
    const prepared = await prepareSource({ content, type: 'pdf', name: 'guide.pdf', pages });
    expect(prepared.metadata.pageCount).toBe(2);
    const first = prepared.chunks.find((c) => c.content.includes('PAGEONE'));
    expect(first?.page).toBe(1);
    const second = prepared.chunks.find((c) => c.content.includes('second page content'));
    expect(second?.page).toBe(2);
  });

  it('leaves page null when pages are unknown', async () => {
    const prepared = await prepareSource({ content: 'plain text source '.repeat(50), type: 'text', name: 'notes.txt' });
    for (const chunk of prepared.chunks) {
      expect(chunk.page ?? null).toBeNull();
    }
  });
});
