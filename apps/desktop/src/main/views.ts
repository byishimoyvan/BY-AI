import os from 'os';
import type { BYAIRuntime } from '@by-ai-lab/runtime';
import { desktopAppName, desktopAppVersion, desktopBuildDate, desktopVersions } from './runtime-host';
import type {
  AgentKitTaskView,
  ApprovalView,
  AuditView,
  ConversationMessageView,
  ConversationView,
  DoctorCheckView,
  ProjectView,
  RuntimeIdentity,
  RuntimeStatusView,
  SecurityView,
  TaskView,
  ToolView,
  VoiceView,
} from '../shared/contract';
import type { ConversationMessage, ConversationRecord } from '@by-ai-lab/runtime';

/** BY HOMIE's port. BY AI only ever reports it; it never binds or kills it. */
export const BY_HOMIE_PORT = 3000;

const MAX_TEXT = 4000;

function clip(value: string, max = MAX_TEXT): string {
  return value.length > max ? `${value.slice(0, max)}\n... [truncated]` : value;
}

/** Tool results are arbitrary JSON; never hand a huge blob to the renderer. */
export function summarizeToolResult(result: unknown): string {
  if (result === null || result === undefined) return '(no output)';
  if (typeof result === 'string') return clip(result, 1200);
  try {
    return clip(JSON.stringify(result, null, 2), 1200);
  } catch {
    return '(unserialisable result)';
  }
}

export function toIdentity(runtime: BYAIRuntime): RuntimeIdentity {
  const v = desktopVersions();
  return {
    appName: desktopAppName(),
    version: desktopAppVersion(),
    buildDate: desktopBuildDate(),
    electron: v.electron,
    chrome: v.chrome,
    node: v.node,
    platform: `${os.platform()} ${os.release()}`,
    arch: os.arch(),
    runtimeLabel: 'BY AI local runtime (single shared instance)',
    workspaceRoot: runtime.config.workspaceRoot,
    projectsRoot: runtime.config.projectsRoot,
    stateFile: runtime.config.stateFile,
    localUserId: runtime.localUserId,
    demoMode: runtime.config.demoMode,
    aiModel: runtime.config.ai.model || '(none)',
    aiConfigured: runtime.config.ai.configured,
    apiPort: runtime.config.apiPort,
    byHomiePortProtected: BY_HOMIE_PORT,
  };
}

export function toStatus(report: Awaited<ReturnType<BYAIRuntime['status']>>): RuntimeStatusView {
  return {
    generatedAt: report.generatedAt,
    components: report.components.map((c) => ({
      id: c.key,
      label: c.label,
      state: c.state,
      detail: c.detail,
    })),
    tasks: { running: report.tasks.running, completed: report.tasks.completed },
    radar: report.radar,
  };
}

export function toDoctorChecks(checks: Awaited<ReturnType<BYAIRuntime['doctor']>>): DoctorCheckView[] {
  return checks.map((c) => ({ key: c.key, label: c.label, status: c.status, detail: clip(c.detail, 400) }));
}

export function toProjects(list: Awaited<ReturnType<BYAIRuntime['projects']['list']>>): ProjectView[] {
  return list.map((p) => ({
    name: p.name,
    path: p.path,
    hasPackageJson: p.hasPackageJson,
    scripts: p.scripts,
    files: p.files,
    description: p.description,
  }));
}

export function toTools(tools: Awaited<ReturnType<BYAIRuntime['toolList']>>): ToolView[] {
  return tools.map((t) => ({
    id: t.id,
    name: t.name,
    risk: t.risk,
    category: t.category,
    description: t.description,
  }));
}

/** Phase 75: map an agentkit task result to the desktop view model. */
export function toAgentKitTaskView(result: {
  taskId: string;
  status: string;
  summary: string;
  steps: Array<{ stepId: string; title?: string; status: string; error?: string; durationMs: number }>;
  artifacts: Array<{ path: string; change: string }>;
  verification: { verdict: string; checks: Array<{ name: string; passed: boolean; detail: string }> } | null;
  warnings: string[];
  errors: string[];
  durationMs: number;
  reversible: boolean;
}): AgentKitTaskView {
  return {
    taskId: result.taskId,
    status: result.status as AgentKitTaskView['status'],
    summary: result.summary,
    steps: result.steps.map((s) => ({
      stepId: s.stepId,
      title: s.title ?? s.stepId,
      status: s.status,
      ...(s.error ? { error: s.error } : {}),
      durationMs: s.durationMs,
    })),
    artifacts: result.artifacts.map((a) => ({ path: a.path, change: a.change })),
    verification: result.verification,
    warnings: [...result.warnings],
    errors: [...result.errors],
    durationMs: result.durationMs,
    reversible: result.reversible,
  };
}

export function toApprovals(records: Array<Record<string, unknown>>): ApprovalView[] {
  return records.map((r) => {
    const created = r.createdAt instanceof Date ? r.createdAt : new Date(String(r.createdAt ?? 0));
    let input = '';
    try {
      input = clip(JSON.stringify(r.input) ?? '', 200);
    } catch {
      input = '(unserialisable input)';
    }
    return {
      id: String(r.id ?? ''),
      tool: String(r.toolId ?? r.tool ?? 'unknown'),
      risk: String(r.risk ?? 'UNKNOWN'),
      status: String(r.status ?? 'PENDING'),
      createdAt: created.toISOString(),
      input,
    };
  });
}

export function toSecurity(
  runtime: BYAIRuntime,
  peer: { detected: boolean; note: string },
  scan: {
    generatedAt: string;
    host: string;
    user: string;
    platform: string;
    firewall: { status: string };
  } | null,
  pendingApprovals: number
): SecurityView {
  return {
    alerts: runtime.security.listAlerts(8).map((a) => ({
      id: a.id,
      severity: a.severity,
      source: a.source,
      message: clip(a.message, 300),
      at: a.at,
    })),
    pendingApprovals,
    firewall: scan ? scan.firewall.status : 'UNKNOWN (not scanned in this session)',
    host: scan?.host ?? os.hostname(),
    user: scan?.user ?? safeUser(),
    platform: scan?.platform ?? `${os.platform()} ${os.release()}`,
    byHomieDetected: peer.detected,
    byHomiePort: BY_HOMIE_PORT,
    byHomieNote: peer.note,
    scannedAt: scan?.generatedAt ?? null,
  };
}

function safeUser(): string {
  try {
    return os.userInfo().username;
  } catch {
    return 'unknown';
  }
}

export function toVoice(report: Awaited<ReturnType<BYAIRuntime['voiceStatus']>>): VoiceView {
  return {
    micState: report.micState,
    micDetail: micStateDetail(report.micState),
    capture: {
      available: report.engine.capture.available,
      detail: clip(report.engine.capture.detail, 200),
      detected: report.engine.capture.detected ?? null,
    },
    stt: { available: report.engine.stt.available, detail: clip(report.engine.stt.detail, 200) },
    tts: {
      available: report.tts.available,
      detail: clip(report.tts.detail, 200),
      speakerOn: report.tts.speakerOn,
    },
    wake: {
      mode: report.wake.mode,
      detectionActive: report.wake.detectionActive,
      detail: clip(report.wake.detail, 200),
    },
    supported: report.engine.supported,
    provider: report.engine.provider,
  };
}

function micStateDetail(state: string): string {
  switch (state) {
    case 'MIC_ACTIVE':
      return 'Microphone granted - BY AI may listen on request.';
    case 'WAKE_DETECTION_ACTIVE':
      return 'Microphone granted and wake detection is listening.';
    case 'MIC_OFF':
      return 'Microphone off. Click the MIC button to grant it.';
    default:
      return String(state);
  }
}

export function toTasks(raw: Array<Record<string, unknown>>): TaskView[] {
  return raw
    .slice(-40)
    .reverse()
    .map((t) => ({
      id: String(t.id ?? ''),
      goal: clip(String(t.goal ?? ''), 160),
      status: String(t.status ?? 'UNKNOWN'),
      createdAt: String(t.createdAt ?? t.updatedAt ?? ''),
      iterations: typeof t.iterations === 'number' ? t.iterations : undefined,
    }));
}

export function toAudit(entries: Array<Record<string, unknown>>): AuditView[] {
  return entries.slice(0, 25).map((e) => ({
    id: String(e.id ?? ''),
    timestamp: String(e.timestamp ?? ''),
    action: clip(String(e.action ?? ''), 120),
    tool: e.tool ? String(e.tool) : undefined,
    result: String(e.result ?? ''),
    approval: e.approval ? String(e.approval) : undefined,
    durationMs: typeof e.durationMs === 'number' ? e.durationMs : undefined,
  }));
}

/**
 * Conversation mappers.
 *
 * The renderer is never handed the raw record: a transcript can be long, and
 * the shape is explicitly narrowed so a new field on disk cannot silently leak
 * into the UI. Content is clipped per message so a huge transcript cannot lock
 * up the window; the full text is still on disk and reachable via export.
 */
const MAX_MESSAGE_CHARS = 8000;

export function toConversationMessage(message: ConversationMessage): ConversationMessageView {
  return {
    id: message.id,
    role: message.role,
    content: clip(message.content, MAX_MESSAGE_CHARS),
    at: message.at,
    taskId: message.taskId ?? null,
    attachments: (message.attachments ?? []).map((a) => ({
      path: a.path,
      name: a.name,
      kind: a.kind,
      sizeBytes: a.sizeBytes,
    })),
  };
}

export function toConversation(record: ConversationRecord): ConversationView {
  return {
    id: record.id,
    title: record.title,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    messages: record.messages.map(toConversationMessage),
  };
}
