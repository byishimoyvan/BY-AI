import type { DetectedModel } from './types';
import { defaultCatalog, type CatalogLookup } from './catalog';

/**
 * Probe sources. Everything is injected so this package never talks to a
 * network or spawns a process itself: the CLI/desktop pass the runtime's real
 * probes (localModelStatus, modelCatalog, config) while tests pass fakes.
 */
export type OllamaProbe = () => Promise<{
  serverRunning: boolean;
  models: Array<{
    name: string;
    sizeBytes?: number;
    parameterSize?: string;
    vision?: boolean;
    embeddings?: boolean;
  }>;
}>;

export type SelectedModelProbe = () => string | null | undefined;

export interface DetectOptions {
  ollama: OllamaProbe;
  catalog?: CatalogLookup;
  selected?: SelectedModelProbe;
}

export interface DetectResult {
  models: DetectedModel[];
  problems: string[];
  serverRunning: boolean;
}

/**
 * Detects what is honestly usable right now. Two drastic rules, on purpose:
 *  1. If the server probe throws or reports not-running, NO model is "ready".
 *  2. Capabilities that the catalog knows about (vision/embeddings) are copied
 *     from the catalog; anything unknown stays unknown — never guessed.
 */
export async function detectModels(options: DetectOptions): Promise<DetectResult> {
  const problems: string[] = [];
  const catalog = options.catalog ?? defaultCatalog;

  let probe;
  try {
    probe = await options.ollama();
  } catch (err) {
    problems.push(`Ollama probe failed: ${errText(err)}`);
    return { models: [], problems, serverRunning: false };
  }

  const serverRunning = probe.serverRunning;
  const models: DetectedModel[] = [];
  for (const m of probe.models) {
    const meta = catalog(m.name);
    models.push({
      name: m.name,
      sizeBytes: m.sizeBytes,
      parameterSize: m.parameterSize,
      capabilities: {
        vision: meta?.vision ?? m.vision ?? false,
        embeddings: meta?.embeddings ?? m.embeddings ?? false,
      },
      reachable: serverRunning,
      source: 'ollama',
      detail: serverRunning ? undefined : 'server is not running',
    });
  }

  if (!serverRunning && probe.models.length > 0) {
    problems.push(`${probe.models.length} model(s) are installed but the server is not running.`);
  }
  if (serverRunning && models.length === 0) {
    problems.push('The server is running but reports no models.');
  }

  return { models, problems, serverRunning };
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}