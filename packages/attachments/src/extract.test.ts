import { describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { decodeUtf8, imageDimensions, pdfTextPreview, xmlToText } from '../src/extract';

function pngBytes(width: number, height: number): Buffer {
  const b = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

describe('decodeUtf8', () => {
  it('strips a UTF-8 BOM', () => {
    const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello')]);
    expect(decodeUtf8(withBom)).toBe('hello');
    expect(decodeUtf8(Buffer.from('plain'))).toBe('plain');
  });
});

describe('imageDimensions', () => {
  it('reads PNG IHDR dimensions', () => {
    const dims = imageDimensions(pngBytes(640, 480));
    expect(dims).toEqual({ width: 640, height: 480 });
  });

  it('reads GIF logical screen', () => {
    const b = Buffer.alloc(10);
    b.write('GIF89a', 0, 'ascii');
    b.writeUInt16LE(320, 6);
    b.writeUInt16LE(200, 8);
    expect(imageDimensions(b)).toEqual({ width: 320, height: 200 });
  });

  it('reads WebP lossless dimensions', () => {
    const b = Buffer.alloc(21);
    b.write('RIFF', 0, 'ascii');
    b.writeUInt32LE(0, 4);
    b.write('WEBP', 8, 'ascii');
    b.write('VP8L', 12, 'ascii');
    b[16] = 0x2f;
    const bits = 99 | (49 << 14);
    b[17] = bits & 0xff;
    b[18] = (bits >> 8) & 0xff;
    b[19] = (bits >> 16) & 0xff;
    b[20] = (bits >> 24) & 0xff;
    expect(imageDimensions(b)).toEqual({ width: 100, height: 50 });
  });

  it('reads BMP BITMAPINFOHEADER', () => {
    const b = Buffer.alloc(26);
    b.write('BM', 0, 'ascii');
    b.writeInt32LE(1024, 18);
    b.writeInt32LE(768, 22);
    expect(imageDimensions(b)).toEqual({ width: 1024, height: 768 });
  });

  it('returns null for non-images', () => {
    expect(imageDimensions(Buffer.from('not really an image'))).toBeNull();
  });
});

describe('xmlToText', () => {
  it('strips Word/Spreadsheet markup while keeping paragraph breaks', () => {
    const xml =
      '<w:document xmlns:w="x"><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Second &amp; final</w:t></w:r></w:p></w:body></w:document>';
    const out = xmlToText(xml);
    expect(out).toContain('Hello');
    expect(out).toContain('Second & final');
    expect(out.split('\n').filter((l) => l.trim()).length).toBeGreaterThanOrEqual(2);
  });

  it('decodes decimal and hex entities', () => {
    expect(xmlToText('&#65;&#x42;')).toBe('AB');
  });
});

describe('pdfTextPreview', () => {
  it('inflates real FlateDecode streams and collects text operators', () => {
    const content = 'BT /F1 12 Tf 100 700 Td (Hello PDF) Tj ET\nBT 100 680 Td [(Second) ( line)] TJ ET\n';
    const compressed = deflateSync(Buffer.from(content));
    const pdf = Buffer.concat([
      Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Page /Length '),
      Buffer.from(String(compressed.length)),
      Buffer.from(' /Filter /FlateDecode >>\nstream\n'),
      compressed,
      Buffer.from('\nendstream\nendobj\n%%EOF\n'),
    ]);
    const out = pdfTextPreview(new Uint8Array(pdf), 1000, 1024 * 1024);
    expect(out.text).toContain('Hello PDF');
    expect(out.text).toContain('Second line');
    expect(out.truncated).toBe(false);
  });

  it('is bounded and honest on huge inputs', () => {
    const big = new Uint8Array(2 * 1024 * 1024);
    big[0] = 0x25; // "%"
    const out = pdfTextPreview(big, 1000, 1024 * 1024);
    expect(out.text).toBe('');
    expect(out.truncated).toBe(true);
  });
});