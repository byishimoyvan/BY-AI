import { OpenAICompatibleProvider } from './openai-compatible';
import { DemoProvider } from './demo-provider';
import { LocalProvider } from './local-provider';
import { FreebuffProvider } from './providers/freebuff/FreebuffProvider';
import { LocalModelProvider } from './providers/local/local-model-provider';
import { ProviderRegistry, ProviderResolution } from './providers/registry';
import { AIProvider } from './types';
export * from './types';
export * from './openai-compatible';
export * from './demo-provider';
export * from './local-provider';
export * from './process';
export * from './providers/registry';
export * from './providers/freebuff/freebuff';
export * from './providers/local/local-model-provider';
export { FreebuffProvider, ProviderRegistry, LocalProvider, LocalModelProvider };

export interface ProviderConfig {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  embeddingModel?: string;
  demoMode?: boolean;
  workspaceRoot?: string;
  provider?: string;
  env?: Record<string, string | undefined>;
  openai?: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    embeddingModel?: string;
  };
}

export function isConfigured(config: ProviderConfig): boolean {
  return Boolean(config.apiKey && config.model);
}

/**
 * Back-compatible synchronous factory — preserves the historical behavior for
 * existing callers (demo when no key, OpenAI otherwise).
 */
export function createAIProvider(config: ProviderConfig): AIProvider {
  if (config.demoMode || !config.apiKey) {
    return new DemoProvider({ workspaceRoot: config.workspaceRoot ?? './workspace' });
  }
  return new OpenAICompatibleProvider({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl || 'https://api.openai.com/v1',
    model: config.model || 'gpt-4-turbo-preview',
    embeddingModel: config.embeddingModel,
  });
}

/**
 * Registry-aware selection. This is the primary entry point for the runtime:
 * it transparently chooses a local model / Freebuff / OpenAI / the
 * deterministic engine based on AI_PROVIDER and real environment checks, and
 * reports exactly why. Never fails the runtime because a cloud account is
 * unfunded, and never claims a local model that is not actually running.
 */
export async function resolveProvider(config: ProviderConfig): Promise<ProviderResolution> {
  const registry = new ProviderRegistry({
    env: { ...(config.env ?? process.env), ...(config.provider ? { AI_PROVIDER: config.provider } : {}) },
    workspaceRoot: config.workspaceRoot,
    openai: config.openai ?? {
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      model: config.model,
      embeddingModel: config.embeddingModel,
    },
    demoMode: config.demoMode,
  });
  return registry.resolve();
}