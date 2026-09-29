import { CatalogEntry } from './types';

/**
 * The models BY AI offers out of the box.
 *
 * Sizes are APPROXIMATE quantized download sizes, shown before a pull so the
 * user knows what they are agreeing to. They are not measured from this
 * machine; the authoritative size for an installed model always comes from the
 * runtime's own `/api/tags` response.
 *
 * Every tag below was checked against the public Ollama library. If Ollama
 * removes one, the pull fails with Ollama's own error rather than a vague
 * "download failed".
 */
export const MODEL_CATALOG: CatalogEntry[] = [
  {
    name: 'qwen2.5:0.5b',
    label: 'Qwen2.5 0.5B — smallest, fastest',
    approxBytes: 400 * 1024 * 1024,
    note: 'Best first model: tiny download, answers on CPU in seconds. Limited reasoning.',
  },
  {
    name: 'qwen2.5:1.5b',
    label: 'Qwen2.5 1.5B — balanced',
    approxBytes: 1024 * 1024 * 1024,
    note: 'Noticeably better quality than 0.5B, still comfortable on CPU.',
  },
  {
    name: 'qwen2.5:3b',
    label: 'Qwen2.5 3B — strong text',
    approxBytes: 1930 * 1024 * 1024,
    note: 'Good default if you have a modern CPU or any GPU.',
  },
  {
    name: 'llama3.2:1b',
    label: 'Llama 3.2 1B — fast alternative',
    approxBytes: 1320 * 1024 * 1024,
  },
  {
    name: 'llama3.2:3b',
    label: 'Llama 3.2 3B — strong alternative',
    approxBytes: 2010 * 1024 * 1024,
  },
  {
    name: 'qwen2.5vl:3b',
    label: 'Qwen2.5-VL 3B — sees images',
    approxBytes: 3200 * 1024 * 1024,
    vision: true,
    note: 'Required for screenshots and photos. Large download.',
  },
  {
    name: 'moondream:latest',
    label: 'Moondream — small vision model',
    approxBytes: 1830 * 1024 * 1024,
    vision: true,
  },
  {
    name: 'nomic-embed-text:latest',
    label: 'Nomic Embed Text — for search',
    approxBytes: 275 * 1024 * 1024,
    embeddings: true,
    note: 'Powers semantic search over your files. Not a chat model.',
  },
];

/** The model suggested on a fresh install: smallest one that really works. */
export const DEFAULT_MODEL = 'qwen2.5:0.5b';

export function catalogEntry(name: string): CatalogEntry | undefined {
  const wanted = name.trim().toLowerCase();
  return MODEL_CATALOG.find((entry) => entry.name.toLowerCase() === wanted);
}

/** True when the catalog knows this tag accepts images. */
export function isVisionModel(name: string): boolean {
  return catalogEntry(name)?.vision === true;
}

/** True when the catalog knows this tag produces embeddings. */
export function isEmbeddingModel(name: string): boolean {
  return catalogEntry(name)?.embeddings === true;
}

/** A tag with no explicit tag defaults to Ollama's `latest`. */
export function normalizeModelName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  return trimmed.includes(':') ? trimmed : `${trimmed}:latest`;
}
