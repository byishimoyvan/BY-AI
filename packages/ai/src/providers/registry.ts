import { AIProvider } from '../types';
import { OpenAICompatibleProvider } from '../openai-compatible';
import { LocalProvider } from '../local-provider';
import { FreebuffProvider } from './freebuff/FreebuffProvider';
import { detectFreebuff, FreebuffInfo } from './freebuff/freebuff';
import { detectOllama, LocalModelProvider, OllamaInfo } from './local/local-model-provider';

export type ProviderKind = 'openai' | 'freebuff' | 'local' | 'localmodel';

/**
 * Full, honest picture of the AI engine stack. Every field is derived from a
 * REAL check (binary probe / env / config) — nothing is assumed.
 */
export interface AiStackReport {
  activeKind: ProviderKind;
  freebuff: FreebuffInfo;
  localModel: OllamaInfo;
  openai: { configured: boolean; model?: string; baseUrl?: string };
  activeReason: string;
  enginesAvailable: { kind: ProviderKind; usable: boolean; note: string }[];
}

export interface RegistryOptions {
  env?: Record<string, string | undefined>;
  workspaceRoot?: string;
  /** Explicit choices (used by the runtime which already parsed config). */
  openai?: { apiKey?: string; baseUrl?: string; model?: string; embeddingModel?: string };
  demoMode?: boolean;
  /** Test seam: override the real Freebuff binary probe. */
  detectFreebuff?: () => Promise<FreebuffInfo>;
  /** Test seam: override the real local model server probe. */
  detectLocalModel?: () => Promise<OllamaInfo>;
}

export interface ProviderResolution {
  kind: ProviderKind;
  provider: AIProvider;
  label: string;
  reason: string;
}

export const DEFAULT_MODEL = 'gpt-4o';

/**
 * ProviderRegistry is THE single place that decides which AI engine drives the
 * agent:
 *
 *   1. A real local model    -> LocalModelProvider (offline, no key, no credits).
 *   2. Freebuff              -> FreebuffProvider (the preferred cloud engine).
 *   3. A paid OpenAI-compatible endpoint, ONLY when the user explicitly asks
 *      for it with AI_PROVIDER=openai. A configured key is not consent: BY AI
 *      never spends money on its own initiative.
 *   4. The deterministic local engine (plans + REAL tools, no model reasoning),
 *      always available so BY AI can still do real work when no model exists.
 *
 * The choice is transparent and inspectable: `byai ai status` prints the exact
 * reason, including an explicit "NO AI MODEL AVAILABLE" state, so the product
 * never pretends to be an assistant while it cannot think.
 */
export class ProviderRegistry {
  private opts: RegistryOptions;
  private env: Record<string, string | undefined>;

  constructor(opts: RegistryOptions = {}) {
    this.opts = opts;
    this.env = opts.env ?? process.env;
  }

  async detect(): Promise<AiStackReport> {
    const freebuff = this.opts.detectFreebuff ? await this.opts.detectFreebuff() : await detectFreebuff();
    const localModel = this.opts.detectLocalModel ? await this.opts.detectLocalModel() : await detectOllama();
    const oaiKey = this.opts.openai?.apiKey ?? this.env.AI_API_KEY ?? this.env.OPENAI_API_KEY;
    const oaiModel = this.opts.openai?.model ?? this.env.AI_MODEL ?? DEFAULT_MODEL;
    const preference = (this.env.AI_PROVIDER ?? 'auto').toLowerCase();

    const openaiConfigured = Boolean(oaiKey && oaiModel);
    const localModelReady = localModel.running && localModel.models.length > 0;
    const localModelName = this.env.AI_LOCAL_MODEL ?? localModel.models[0];

    let activeKind: ProviderKind;
    let activeReason: string;

    if (preference === 'localmodel' || preference === 'ollama') {
      if (localModelReady) {
        activeKind = 'localmodel';
        activeReason = `AI_PROVIDER=localmodel: a real local model is serving on ${localModel.baseUrl} (${localModelName}). Inference stays on this machine — no API key, no credits.`;
      } else {
        activeKind = 'local';
        activeReason = `AI_PROVIDER=localmodel requested but no usable local model was found: ${localModel.detail}`;
      }
    } else if (preference === 'local') {
      activeKind = 'local';
      activeReason = 'AI_PROVIDER=local: deterministic planner + REAL tools only (no model reasoning).';
    } else if (preference === 'freebuff') {
      activeKind = 'freebuff';
      activeReason = freebuff.installed
        ? `AI_PROVIDER=freebuff explicitly selected. Freebuff ${freebuff.version ?? ''} is installed but its CLI is interactive-only (no non-interactive prompt flag); it needs \`freebuff login\` and a TTY, so headless calls are best-effort.`
        : 'AI_PROVIDER=freebuff selected but Freebuff is not installed (npm install -g freebuff).';
      if (!freebuff.installed) activeKind = 'local';
    } else if (preference === 'openai') {
      activeKind = 'openai';
      activeReason = `AI_PROVIDER=openai explicitly selected (model: ${oaiModel}). An exhausted account produces a clear error; the agent then falls back to real-tool local execution.`;
    } else {
      // 'auto' (and the unset default).
      //
      // Order is deliberate and follows the product rules:
      //   1. a real local model  - no key, no credits, works offline
      //   2. Freebuff            - the user's preferred cloud engine
      //   3. OpenAI              - NEVER automatic. A configured key is not
      //                             consent: it is only used when the user
      //                             explicitly sets AI_PROVIDER=openai, so BY
      //                             AI can never quietly spend credits.
      if (localModelReady) {
        activeKind = 'localmodel';
        activeReason = `A real local model is serving on ${localModel.baseUrl} (${localModelName}). Selected automatically because it needs no API key and no credits.`;
      } else if (freebuff.installed) {
        activeKind = 'freebuff';
        activeReason =
          'No local model server. Freebuff is installed and is the configured cloud engine, but its CLI is a TTY chat client ' +
          '(`freebuff login` required, auth state cannot be checked headlessly), so calls are best-effort.';
      } else if (openaiConfigured) {
        activeKind = 'local';
        activeReason =
          `An OpenAI-compatible endpoint is configured (${oaiModel}) but BY AI will NOT use it automatically: ` +
          'paid engines are opt-in so credits are never spent without being asked. ' +
          'Set AI_PROVIDER=openai to enable it. Until then the deterministic local engine runs the real tools.';
      } else {
        activeKind = 'local';
        activeReason =
          'NO AI MODEL AVAILABLE. BY AI is not answering with intelligence right now: ' +
          'the deterministic engine can only plan and run real tools, it cannot think. ' +
          'Start a local model (ollama serve, then `ollama pull qwen2.5:0.5b`), install Freebuff (`npm i -g freebuff` then `freebuff login`), ' +
          'or set AI_PROVIDER=openai with a key.';
      }
    }

    return {
      activeKind,
      freebuff,
      localModel,
      openai: { configured: openaiConfigured, model: oaiModel, baseUrl: this.opts.openai?.baseUrl ?? this.env.AI_BASE_URL },
      activeReason,
      enginesAvailable: [
        {
          kind: 'localmodel',
          usable: localModelReady,
          note: localModelReady
            ? `local model server ready (${localModelName}) at ${localModel.baseUrl} — no credits`
            : localModel.detail,
        },
        { kind: 'freebuff', usable: freebuff.installed, note: freebuff.installed ? 'installed; interactive login required (FreebuffProvider best-effort headless)' : 'not installed' },
        {
          kind: 'openai',
          usable: openaiConfigured,
          note: openaiConfigured
            ? `configured (${oaiModel}) but NOT used automatically - set AI_PROVIDER=openai to opt in`
            : 'no API key configured',
        },
        {
          kind: 'local',
          usable: true,
          note: 'always available: deterministic plan + real tools (no fake results, but also no intelligence)',
        },
      ],
    };
  }

  async resolve(): Promise<ProviderResolution> {
    const report = await this.detect();
    const ws = this.opts.workspaceRoot ?? process.cwd();

    switch (report.activeKind) {
      case 'localmodel': {
        const name = this.env.AI_LOCAL_MODEL ?? report.localModel.models[0];
        return {
          kind: 'localmodel',
          provider: new LocalModelProvider({
            baseUrl: report.localModel.baseUrl,
            model: name,
            embeddingModel: this.env.AI_LOCAL_EMBEDDING_MODEL,
          }),
          label: `Local model (${name})`,
          reason: report.activeReason,
        };
      }
      case 'freebuff':
        return {
          kind: 'freebuff',
          provider: new FreebuffProvider({ workspaceRoot: ws }),
          label: 'Freebuff',
          reason: report.activeReason,
        };
      case 'openai':
        return {
          kind: 'openai',
          provider: new OpenAICompatibleProvider({
            apiKey: this.opts.openai?.apiKey ?? this.env.AI_API_KEY ?? this.env.OPENAI_API_KEY ?? '',
            baseUrl: this.opts.openai?.baseUrl ?? this.env.AI_BASE_URL ?? 'https://api.openai.com/v1',
            model: this.opts.openai?.model ?? this.env.AI_MODEL ?? DEFAULT_MODEL,
            embeddingModel: this.opts.openai?.embeddingModel ?? this.env.AI_EMBEDDING_MODEL,
          }),
          label: `OpenAI (${this.opts.openai?.model ?? this.env.AI_MODEL ?? DEFAULT_MODEL})`,
          reason: report.activeReason,
        };
      case 'local':
      default:
        return {
          kind: 'local',
          provider: new LocalProvider({ workspaceRoot: ws }),
          label: 'Local deterministic engine',
          reason: report.activeReason,
        };
    }
  }
}