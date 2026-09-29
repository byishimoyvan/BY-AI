/**
 * Optional capability metadata for a model name. The orchestrator core does NOT
 * ship a hardcoded catalog; this lookup is supplied by the caller (the runtime
 * already has a real `modelCatalog()`). The default lookup knows nothing, so an
 * integration that forgets to pass one degrades to "unknown capabilities",
 * which is the honest state.
 */
export interface CatalogEntry {
  vision: boolean;
  embeddings: boolean;
}

export type CatalogLookup = (name: string) => CatalogEntry | undefined;

export const defaultCatalog: CatalogLookup = () => undefined;

/**
 * Model families BY AI can route to when the user's machine provides them.
 * This is a *capability taxonomy only* — it is used to recommend and to label
 * roles, never to claim a model is installed.
 */
export interface ModelFamilySpec {
  family: string;
  purpose: 'general' | 'reasoning' | 'coding' | 'vision' | 'embeddings';
  exampleTags: string[];
}

export const KNOWN_FAMILIES: ModelFamilySpec[] = [
  { family: 'Qwen3', purpose: 'general', exampleTags: ['qwen3:0.6b', 'qwen3:4b', 'qwen3:8b'] },
  { family: 'Gemma', purpose: 'general', exampleTags: ['gemma3:4b', 'gemma3:12b'] },
  { family: 'Llama 3.2', purpose: 'general', exampleTags: ['llama3.2:1b', 'llama3.2:3b'] },
  { family: 'DeepSeek-R1', purpose: 'reasoning', exampleTags: ['deepseek-r1:1.5b', 'deepseek-r1:8b'] },
  { family: 'Qwen Coder', purpose: 'coding', exampleTags: ['qwen3-coder:1.7b', 'qwen3-coder:8b'] },
  { family: 'Qwen2.5 Coder', purpose: 'coding', exampleTags: ['qwen2.5-coder:1.5b', 'qwen2.5-coder:3b', 'qwen2.5-coder:7b'] },
  { family: 'Gemma Vision', purpose: 'vision', exampleTags: ['gemma3:12b', 'gemma3:27b'] },
  { family: 'Moondream', purpose: 'vision', exampleTags: ['moondream:latest'] },
  { family: 'nomic-embed-text', purpose: 'embeddings', exampleTags: ['nomic-embed-text'] },
  { family: 'EmbeddingGemma', purpose: 'embeddings', exampleTags: ['embeddinggemma'] },
];