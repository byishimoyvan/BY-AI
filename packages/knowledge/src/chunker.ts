export interface ChunkOptions {
  maxChunkChars?: number;
  overlapChars?: number;
}

const DEFAULT_MAX_CHUNK_CHARS = 2000;
const DEFAULT_OVERLAP_CHARS = 200;

/**
 * Split text into overlapping chunks on word/paragraph boundaries so the
 * content can be indexed (embedded) and searched independently.
 */
export function chunkText(text: string, opts: ChunkOptions = {}): string[] {
  const maxChunk = opts.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS;
  const overlap = opts.overlapChars ?? DEFAULT_OVERLAP_CHARS;

  const cleaned = text.trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChunk) return [cleaned];

  const chunks: string[] = [];
  let start = 0;
  while (start < cleaned.length) {
    let end = start + maxChunk;
    if (end < cleaned.length) {
      const boundary = cleaned.lastIndexOf('\n', end);
      if (boundary > start + maxChunk / 2) {
        end = boundary;
      } else {
        const space = cleaned.lastIndexOf(' ', end);
        if (space > start + maxChunk / 2) end = space;
      }
    }
    const chunk = cleaned.slice(start, end).trim();
    if (chunk) chunks.push(chunk);
    if (end >= cleaned.length) break;
    start = Math.max(start + 1, end - overlap);
  }

  return chunks;
}

export function estimateTokens(text: string): number {
  // rough heuristic: ~4 chars/token
  return Math.ceil(text.length / 4);
}