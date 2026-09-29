import path from 'path';
import os from 'os';
import { isConfigured } from '@by-ai-lab/ai';
import { ShellKind } from '@by-ai-lab/executor';
import { SecretRedactor } from '@by-ai-lab/security';

export interface BYAIConfig {
  workspaceRoot: string;
  /** The BY AI checkout root — the agent's authorized working area (Phase 75). */
  projectRoot?: string;
  projectsRoot: string;
  stateFile: string;
  /** Durable chat transcripts (see conversation-store.ts). */
  conversationsFile: string;
  logsDir: string;
  defaultShell: ShellKind;
  demoMode: boolean;
  maxAgentIterations: number;
  maxToolCalls: number;
  maxRuntime: string;
  webPort: number;
  apiPort: number;
  terminalTimeoutMs: number;
  commandTimeoutMs: number;
  outputLimitBytes: number;
  approvalWaitMs: number;
  networkToolsEnabled: boolean;
  ai: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    embeddingModel?: string;
    configured: boolean;
  };
  logging: {
    maxLogSize: number;
    maxLogFiles: number;
    retentionDays: number;
  };
}

const DEFAULT_WORKSPACE = path.resolve(process.cwd(), 'workspace');

export function loadConfig(env: Record<string, string | undefined> = process.env): BYAIConfig {
  const workspaceRoot = path.resolve(
    env.BYAI_WORKSPACE_ROOT || env.WORKSPACE_ROOT || DEFAULT_WORKSPACE
  );

  const aiApiKey = env.AI_API_KEY || '';
  const aiModel = env.AI_MODEL || '';
  const shellRaw = (env.BYAI_DEFAULT_SHELL || 'powershell').toLowerCase();

  const projectRoot = path.resolve(env.BYAI_PROJECT_ROOT || path.dirname(workspaceRoot));

  return {
    workspaceRoot,
    projectRoot,
    projectsRoot: path.join(workspaceRoot, 'projects'),
    stateFile: path.join(workspaceRoot, 'temp', 'runtime-state.json'),
    conversationsFile: path.join(workspaceRoot, 'data', 'conversations.json'),
    logsDir: path.join(workspaceRoot, 'logs'),
    defaultShell: shellRaw === 'cmd' ? 'cmd' : 'powershell',
    demoMode: (env.BYAI_DEMO_MODE ?? 'false') === 'true',
    maxAgentIterations: toInt(env.BYAI_MAX_AGENT_ITERATIONS, 8),
    maxToolCalls: toInt(env.BYAI_MAX_TOOL_CALLS, 50),
    maxRuntime: env.BYAI_MAX_RUNTIME || '8h',
    webPort: toInt(env.BYAI_WEB_PORT, 3001),
    apiPort: toInt(env.BYAI_API_PORT, 3002),
    terminalTimeoutMs: toInt(env.TERMINAL_TIMEOUT_MS, 30_000),
    commandTimeoutMs: toInt(env.COMMAND_TIMEOUT_MS, 30_000),
    outputLimitBytes: toInt(env.TERMINAL_OUTPUT_LIMIT_KB, 100) * 1024,
    approvalWaitMs: toInt(env.APPROVAL_WAIT_MS, 5 * 60 * 1000),
    networkToolsEnabled: (env.NETWORK_TOOLS_ENABLED ?? 'false') === 'true',
    ai: {
      apiKey: aiApiKey,
      baseUrl: env.AI_BASE_URL,
      model: aiModel,
      embeddingModel: env.AI_EMBEDDING_MODEL,
      configured: isConfigured({ apiKey: aiApiKey, model: aiModel }),
    },
    logging: {
      maxLogSize: toInt(env.MAX_LOG_SIZE, 10 * 1024 * 1024),
      maxLogFiles: toInt(env.MAX_LOG_FILES, 5),
      retentionDays: toInt(env.RETENTION_DAYS, 14),
    },
  };
}

/** Safe, redacted view of the configuration for `byai config`. */
export function safeConfigSummary(cfg: BYAIConfig): Record<string, string> {
  return {
    workspaceRoot: cfg.workspaceRoot,
    projectsRoot: cfg.projectsRoot,
    defaultShell: cfg.defaultShell,
    demoMode: cfg.demoMode ? 'true' : 'false',
    maxAgentIterations: String(cfg.maxAgentIterations),
    maxToolCalls: String(cfg.maxToolCalls),
    maxRuntime: cfg.maxRuntime,
    webPort: String(cfg.webPort),
    apiPort: String(cfg.apiPort),
    aiProvider: cfg.ai.configured ? 'CONFIGURED' : 'NOT CONFIGURED',
    aiModel: cfg.ai.model || 'NOT CONFIGURED',
    aiApiKey: cfg.ai.apiKey ? 'CONFIGURED' : 'NOT CONFIGURED',
    networkToolsEnabled: cfg.networkToolsEnabled ? 'true' : 'false',
    os: `${os.platform()} ${os.release()}`,
    hostname: os.hostname(),
    user: os.userInfo().username,
  };
}

export function redactConfig(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    const lower = k.toLowerCase();
    if (
      lower.includes('key') ||
      lower.includes('secret') ||
      lower.includes('token') ||
      lower.includes('password') ||
      lower.includes('url') ||
      lower.includes('cookie')
    ) {
      out[k] = 'CONFIGURED';
    } else {
      out[k] = SecretRedactor.redactString(v);
    }
  }
  return out;
}

function toInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}