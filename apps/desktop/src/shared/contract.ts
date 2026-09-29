/**
 * BY AI desktop - shared IPC contract.
 *
 * This module is the ONLY place where the main process, the preload bridge
 * and the renderer agree on names. It is bundled into all three, so it must
 * stay free of any Node, Electron or DOM dependency.
 *
 * Security model: the renderer never receives `ipcRenderer`, `require`, `fs` or
 * a shell. It gets a frozen object of named operations, each backed by a
 * validated handler in the main process.
 */

/** Every channel the desktop app is allowed to use. Nothing else exists. */
export const IPC = {
  invoke: {
    bootstrap: 'byai:bootstrap',
    runtimeStatus: 'byai:runtime.status',
    runtimeDoctor: 'byai:runtime.doctor',
    runtimeConfig: 'byai:runtime.config',
    runtimeTools: 'byai:runtime.tools',
    agentTools: 'byai:agent.tools',
    agentRun: 'byai:agent.run',
    agentHistory: 'byai:agent.history',
    systemInfo: 'byai:system.info',
    projectsList: 'byai:projects.list',
    projectsInspect: 'byai:projects.inspect',
    securitySummary: 'byai:security.summary',
    securityScan: 'byai:security.scan',
    approvalsList: 'byai:approvals.list',
    approvalsDecide: 'byai:approvals.decide',
    voiceStatus: 'byai:voice.status',
    voiceMic: 'byai:voice.mic',
    voiceListen: 'byai:voice.listen',
    voiceSpeak: 'byai:voice.speak',
    voiceWakeMode: 'byai:voice.wake',
    tasksList: 'byai:tasks.list',
    auditRecent: 'byai:audit.recent',
    agentSend: 'byai:agent.send',
    agentDecide: 'byai:agent.approval.decide',
    agentCancel: 'byai:agent.cancel',
    conversationList: 'byai:conversation.list',
    conversationGet: 'byai:conversation.get',
    conversationCreate: 'byai:conversation.create',
    conversationAppend: 'byai:conversation.append',
    conversationRename: 'byai:conversation.rename',
    conversationDelete: 'byai:conversation.delete',
    conversationSearch: 'byai:conversation.search',
    conversationExport: 'byai:conversation.export',
    localAiStatus: 'byai:localai.status',
    localAiCatalog: 'byai:localai.catalog',
    localAiInstall: 'byai:localai.install',
    localAiStart: 'byai:localai.start',
    localAiStop: 'byai:localai.stop',
    localAiPull: 'byai:localai.pull',
    localAiRemove: 'byai:localai.remove',
    localAiSelect: 'byai:localai.select',
    localAiTest: 'byai:localai.test',
    agentTranscribe: 'byai:agent.transcribe',
    companionStatus: 'byai:companion.status',
    companionPairingCreate: 'byai:companion.pairing.create',
    companionPairingDecide: 'byai:companion.pairing.decide',
    companionNotificationPref: 'byai:companion.notification.pref',
    companionConnect: 'byai:companion.connect',
    companionDisconnect: 'byai:companion.disconnect',
    companionDevicePermissions: 'byai:companion.device.permissions',
    companionDeviceRevoke: 'byai:companion.device.revoke',
    companionSendFile: 'byai:companion.file.send',
    companionNotificationsRead: 'byai:companion.notifications.read',
    filesPick: 'byai:files.pick',
    filesAttach: 'byai:files.attach',
    filesList: 'byai:files.list',
    filesPreview: 'byai:files.preview',
    filesRemove: 'byai:files.remove',
  },
  /** Single main -> renderer push channel carrying a DesktopEvent union. */
  event: 'byai:event',
} as const;

export type AgentMode = 'GENERAL' | 'DEVELOPER' | 'DEBUGGER' | 'RESEARCHER' | 'SECURITY';

export const AGENT_MODES: readonly AgentMode[] = [
  'GENERAL',
  'DEVELOPER',
  'DEBUGGER',
  'RESEARCHER',
  'SECURITY',
];

/** Mirrors @by-ai-lab/voice: the real wake modes, nothing invented. */
export const WAKE_MODES = ['OFF', 'CLAP_WAKE', 'WAKE_WORD', 'CLAP_AND_WAKE_WORD'] as const;
export type WakeMode = (typeof WAKE_MODES)[number];

/** Mirrors @by-ai-lab/voice MicState. */
export const MIC_STATES = ['MIC_OFF', 'MIC_ACTIVE', 'WAKE_DETECTION_ACTIVE'] as const;
export type MicState = (typeof MIC_STATES)[number];

export interface RuntimeIdentity {
  appName: string;
  version: string;
  /** When this exact build was produced — makes a stale install obvious. */
  buildDate: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  arch: string;
  /** The one and only BY AI runtime instance behind this window. */
  runtimeLabel: string;
  workspaceRoot: string;
  projectsRoot: string;
  stateFile: string;
  localUserId: string;
  demoMode: boolean;
  aiModel: string;
  aiConfigured: boolean;
  apiPort: number;
  /** BY AI's own optional API port. Never 3000 (BY HOMIE owns that). */
  byHomiePortProtected: number;
}

export interface DoctorCheckView {
  key: string;
  label: string;
  status: 'OK' | 'WARN' | 'FAIL';
  detail: string;
}

export interface StatusComponentView {
  id: string;
  label: string;
  state: string;
  detail: string;
}

export interface RuntimeStatusView {
  generatedAt: string;
  components: StatusComponentView[];
  tasks: { running: number; completed: number };
  radar: string[];
}

export interface ProjectView {
  name: string;
  path: string;
  hasPackageJson: boolean;
  scripts: string[];
  files: number;
  description?: string;
}

export interface ToolView {
  id: string;
  name: string;
  risk: string;
  category: string;
  description?: string;
}

export interface ApprovalView {
  id: string;
  tool: string;
  risk: string;
  status: string;
  createdAt: string;
  input: string;
}

export interface SecurityView {
  alerts: Array<{ id: string; severity: string; source: string; message: string; at: string }>;
  pendingApprovals: number;
  firewall: string;
  host: string;
  user: string;
  platform: string;
  /** True when a foreign process (BY HOMIE) owns the protected port. */
  byHomieDetected: boolean;
  byHomiePort: number;
  byHomieNote: string;
  scannedAt: string | null;
}

export interface VoiceView {
  micState: MicState;
  micDetail: string;
  capture: { available: boolean; detail: string; detected: string | null };
  stt: { available: boolean; detail: string };
  tts: { available: boolean; detail: string; speakerOn: boolean };
  wake: { mode: string; detectionActive: boolean; detail: string };
  supported: boolean;
  provider: string;
}

export interface TaskView {
  id: string;
  goal: string;
  status: string;
  createdAt: string;
  iterations?: number;
}

export interface AuditView {
  id: string;
  timestamp: string;
  action: string;
  tool?: string;
  result: string;
  approval?: string;
  durationMs?: number;
}

export interface BootstrapView {
  identity: RuntimeIdentity;
  status: RuntimeStatusView;
  doctor: DoctorCheckView[];
  projects: ProjectView[];
  tools: ToolView[];
  approvals: ApprovalView[];
  security: SecurityView;
  voice: VoiceView;
  tasks: TaskView[];
  audit: AuditView[];
  aiEngine: { label: string; reason: string; model: string };
  bootLog: string[];
}

/** A single approval the agent is blocked on, rendered as a prompt. */
export interface ApprovalPrompt {
  token: string;
  approvalId: string;
  tool: string;
  reason: string;
  risk: string;
  input: unknown;
}

export type DesktopEvent =
  | { type: 'ready'; identity: RuntimeIdentity }
  | { type: 'log'; level: 'info' | 'warn' | 'error' | 'agent' | 'tool' | 'approval' | 'security'; text: string; at: string }
  | { type: 'localai.progress'; progress: LocalAiProgressEvent }
  | { type: 'voice.wake'; detail: string }
  | { type: 'agent.started'; runId: string; goal: string; mode: AgentMode }
  | { type: 'agent.thinking'; step?: string }
  | { type: 'agent.plan'; steps: Array<{ description: string; tool: string | null }> }
  | { type: 'agent.context'; engines: string[]; sources: number; warnings: string[]; knowledgeSources?: string[] }
  | { type: 'agent.local_fallback'; reason: string; tool: string }
  | { type: 'tool.selected'; tool: string }
  | { type: 'tool.started'; tool: string }
  | { type: 'tool.progress'; tool: string; message: string }
  | { type: 'tool.completed'; tool: string; summary: string }
  | { type: 'tool.failed'; tool: string; error: string }
  | { type: 'change_set'; path: string; created: boolean; diff: string }
  | { type: 'message.delta'; content: string }
  | { type: 'approval.request'; prompt: ApprovalPrompt }
  | { type: 'approval.resolved'; approvalId: string; tool: string; decision: 'APPROVED' | 'REJECTED' | 'EXPIRED' }
  | { type: 'agent.completed'; taskId: string; response: string; status: string; iterations: number }
  | { type: 'agent.failed'; taskId: string; error: string }
  | { type: 'agent.cancelled'; runId: string }
  | { type: 'approvals.changed'; approvals: ApprovalView[] }
  | { type: 'projects.changed'; projects: ProjectView[] }
  | { type: 'security.changed'; security: SecurityView }
  | { type: 'voice.changed'; voice: VoiceView }
  | { type: 'companion.changed'; companion: CompanionView }
  | { type: 'companion.notification'; notification: CompanionNotificationView }
  | { type: 'companion.phone_event'; text: string }
  | { type: 'companion.pairing_request'; request: CompanionPairingRequestView }
  | { type: 'files.attached'; file: { name: string; percent: number; saved: boolean; error?: string } }
  | { type: 'error'; scope: string; message: string };

/** A phone asking to pair, shown as a NEW DEVICE REQUEST card on the desktop. */
export interface CompanionPairingRequestView {
  claimId: string;
  name: string;
  platform: string;
  requestedAt: string;
  expiresAt: string;
}

/** A file the user attached to a chat message. */
export interface ConversationAttachmentView {
  path: string;
  name: string;
  kind: 'file' | 'pdf' | 'image' | 'other';
  sizeBytes: number;
}

export interface ConversationMessageView {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  at: string;
  taskId?: string | null;
  attachments?: ConversationAttachmentView[];
}

/** Sidebar entry: a conversation without its message bodies. */
export interface ConversationSummaryView {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  lastMessage: string;
}

export interface ConversationView {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ConversationMessageView[];
}

export interface ConversationAppendRequest {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  taskId?: string | null;
  attachments?: ConversationAttachmentView[];
}

// ---------------------------------------------------------------------------
// Phase 9: Local AI (Ollama) views.
// ---------------------------------------------------------------------------

export interface InstalledModelView {
  name: string;
  sizeBytes?: number;
  parameterSize?: string;
  quantization?: string;
  vision?: boolean;
  embeddings?: boolean;
  modifiedAt?: string;
}

export interface CatalogModelView {
  name: string;
  label: string;
  approxBytes: number;
  vision?: boolean;
  embeddings?: boolean;
  note?: string;
}

export interface LauncherView {
  title: string;
  detail: string;
}

/** Phase 74: the orchestrator's decision + plan for a representative request. */
export interface LocalOrchestrationStep {
  role: string;
  model: string;
}

export interface LocalHardwareView {
  os: string;
  ramGB: number;
  ramUsedRatio: number;
  gpu: string | null;
}

export interface LocalOrchestrationView {
  requestText: string;
  category: string;
  taskType: string;
  complexity: string;
  needs: string[];
  chosen: string | null;
  reason: string;
  modelSource: string;
  eligible: string[];
  steps: LocalOrchestrationStep[];
  embeddingModel?: string;
  deEscalated: boolean;
  roster: Array<{ model: string; role: string; ready: boolean; estGB: number | null; vision: boolean; embeddings: boolean }>;
  hardware: LocalHardwareView | null;
  provenance: Array<{ step: string; detail: string }>;
}

export interface LocalAiView {
  serverRunning: boolean;
  managedByApp: boolean;
  owner: 'app' | 'user' | 'none';
  baseUrl: string;
  installed: boolean;
  binaryPath?: string;
  binaryVersion?: string;
  models: InstalledModelView[];
  modelCount: number;
  selectedModel?: string;
  defaultModel?: string;
  detail: string;
  problems: string[];
  busy?: boolean;
  lastError?: string;
  /** Phase 74: which model the orchestrator policy picks, and why. */
  orchestration?: LocalOrchestrationView;
}

export interface LocalAiProgressEvent {
  kind: 'pull' | 'download';
  model?: string;
  status: string;
  percent?: number;
  receivedBytes?: number;
  totalBytes?: number;
  done: boolean;
  error?: string;
}

export interface LocalAiPullRequest {
  model: string;
}

export interface LocalAiSelectRequest {
  model: string;
}

export interface LocalAiRemoveRequest {
  model: string;
}

export interface AgentSendRequest {
  text: string;
  mode: AgentMode;
  /** Files the user attached to this message (Phase 73). */
  attachments?: DesktopAttachmentView[];
}

export interface AgentSendResult {
  ok: boolean;
  runId?: string;
  taskId?: string;
  status?: string;
  response?: string;
  error?: string;
}

export interface AgentDecideRequest {
  token: string;
  decision: 'approve' | 'reject';
}

export interface ApprovalsDecideRequest {
  id: string;
  decision: 'approve' | 'reject' | 'cancel';
}

export interface VoiceMicRequest {
  enabled: boolean;
}

export interface VoiceListenRequest {
  timeoutMs?: number;
}

export interface VoiceSpeakRequest {
  text: string;
  /** When true the runtime also speaks the reply. */
  speak?: boolean;
}

export interface VoiceWakeRequest {
  mode: WakeMode;
}

// ---------------------------------------------------------------------------
// Phase 11: mobile companion (relay, pairing, notifications, remote commands).
// ---------------------------------------------------------------------------

export interface CompanionDeviceView {
  deviceId: string;
  name: string;
  platform: string;
  pairedAt: string;
  permissions: {
    viewSecurity: boolean;
    viewSystemStatus: boolean;
    askAi: boolean;
    runReadOnlyTools: boolean;
    approveActions: boolean;
    remoteCommands: boolean;
    remoteFileWrite: boolean;
    remoteSecurityActions: boolean;
  };
}

export interface CompanionNotificationView {
  id: string;
  type: string;
  severity: string;
  title: string;
  body: string;
  createdAt: string;
  deviceName: string;
  sensitive: boolean;
  groupCount?: number;
}

export interface CompanionView {
  connection: 'OFFLINE' | 'CONNECTING' | 'CONNECTED' | 'AUTHENTICATION_ERROR' | 'NOT_CONFIGURED';
  connectedAt?: string;
  lastError?: string;
  relayUrl?: string;
  devices: CompanionDeviceView[];
  notifications: CompanionNotificationView[];
  /** Per-category push toggles (spec 11). */
  notificationPolicy?: Record<string, boolean>;
}

export interface CompanionPairingView {
  code: string;
  expiresAt: string;
  ttlSeconds: number;
  /** QR code as an inline SVG string (self-contained, no network fetch). */
  qrSvg: string;
  /** What the QR encodes, so the user can type it manually if preferred. */
  payload: string;
}

export interface CompanionPermissionsRequest {
  deviceId: string;
  permissions: CompanionDeviceView['permissions'];
}

export interface CompanionRevokeRequest {
  deviceId: string;
}

export interface CompanionReadRequest {
  ids: string[];
}

/** A file stored by BY AI (Phase 73), presented to the renderer. */
export interface DesktopAttachmentView {
  id: string;
  name: string;
  /** Resolved location under the attachment store root (app-owned path). */
  path: string;
  kind: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
}

/** A preview the renderer can render (extracted text or honest reason). */
export interface DesktopAttachmentPreview extends DesktopAttachmentView {
  text?: string;
  width?: number;
  height?: number;
  truncated?: boolean;
  reason?: string;
}

export interface DesktopAttachmentSaveResult {
  saved: DesktopAttachmentView[];
  rejected: Array<{ name: string; reason: string }>;
}

/** Phase 75: result of one autonomous agent task (advanced diagnostics view). */
export interface AgentKitTaskView {
  taskId: string;
  status: 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'CANCELLED' | 'TIMEOUT' | 'BLOCKED';
  summary: string;
  steps: Array<{ stepId: string; title: string; status: string; error?: string; durationMs: number }>;
  artifacts: Array<{ path: string; change: string }>;
  verification: { verdict: string; checks: Array<{ name: string; passed: boolean; detail: string }> } | null;
  warnings: string[];
  errors: string[];
  durationMs: number;
  reversible: boolean;
}

/** The exact surface exposed on `window.byai` by the preload bridge. */
export interface ByAiBridge {
  readonly app: 'BY AI';
  readonly apiVersion: number;
  /**
   * Demo / kiosk mode: a prompt the window sends to itself once the runtime
   * handshake completes. Empty unless BYAI_DESKTOP_AUTOSEND was set by the
   * launcher, so normal launches are unaffected.
   */
  readonly autoSend: string;
  identity(): Promise<RuntimeIdentity>;
  bootstrap(): Promise<BootstrapView>;
  runtime: {
    status(): Promise<RuntimeStatusView>;
    doctor(): Promise<DoctorCheckView[]>;
    config(): Promise<Record<string, string>>;
    tools(): Promise<ToolView[]>;
    systemInfo(): Promise<{ hostname: string; os: string; arch: string; release: string; user: string }>;
  };
  projects: {
    list(): Promise<ProjectView[]>;
    inspect(name: string): Promise<ProjectView & { fileList: string[] }>;
  };
  security: {
    summary(): Promise<SecurityView>;
    scan(): Promise<SecurityView>;
  };
  approvals: {
    list(): Promise<ApprovalView[]>;
    decide(req: ApprovalsDecideRequest): Promise<{ ok: boolean; status: string; error?: string }>;
  };
  voice: {
    status(): Promise<VoiceView>;
    setMic(req: VoiceMicRequest): Promise<{ ok: boolean; detail: string; state: string }>;
    listen(req?: VoiceListenRequest): Promise<{ transcript: string; confidence: number; detail: string }>;
    speak(req: VoiceSpeakRequest): Promise<{ ok: boolean; detail: string }>;
    setWakeMode(req: VoiceWakeRequest): Promise<{ mode: string; detail: string; error?: string }>;
  };
  tasks: {
    list(): Promise<TaskView[]>;
  };
  audit: {
    recent(): Promise<AuditView[]>;
  };
  agent: {
    send(req: AgentSendRequest): Promise<AgentSendResult>;
    decide(req: AgentDecideRequest): Promise<{ ok: boolean }>;
    cancel(): Promise<{ ok: boolean; detail: string }>;
  };
  /** Phase 75: autonomous agent toolkit (advanced surface). */
  agentKit: {
    tools(): Promise<Array<{ id: string; name: string; description: string; category: string; permission: string; reversible: boolean; parallelizable: boolean }>>;
    run(req: { request: string; dryRun: boolean }): Promise<AgentKitTaskView>;
    history(): Promise<AgentKitTaskView[]>;
  };
  /** Durable chat history, stored in the workspace so chats survive a restart. */
  conversations: {
    list(): Promise<ConversationSummaryView[]>;
    get(id: string): Promise<ConversationView | null>;
    create(title?: string): Promise<ConversationView>;
    append(id: string, req: ConversationAppendRequest): Promise<ConversationMessageView>;
    rename(id: string, title: string): Promise<ConversationView>;
    remove(id: string): Promise<{ ok: boolean }>;
    search(query: string): Promise<ConversationSummaryView[]>;
    exportText(id: string): Promise<{ text: string }>;
  };
  /** Durable chat history, stored in the workspace so chats survive a restart. */
  localAi: {
    status(): Promise<LocalAiView>;
    catalog(): Promise<CatalogModelView[]>;
    install(): Promise<LocalAiView>;
    start(): Promise<LocalAiView>;
    stop(): Promise<LocalAiView>;
    pull(req: LocalAiPullRequest): Promise<{ ok: boolean; appeared: boolean; status: LocalAiView; error?: string }>;
    remove(req: LocalAiRemoveRequest): Promise<LocalAiView>;
    select(req: LocalAiSelectRequest): Promise<{ ok: boolean; installed: boolean; detail: string }>;
    test(): Promise<{ ok: boolean; model?: string; response: string; detail: string }>;
  };
  /** Speech-to-text through the runtime recogniser (voice loop step 1). */
  transcribe(req?: { timeoutMs?: number }): Promise<{ transcript: string; confidence: number; detail: string }>;
  /** Phase 73: fast, local, validated file attachments with previews. */
  files: {
    /** Native file picker: stores the selection and returns what was saved. */
    pick(): Promise<DesktopAttachmentSaveResult>;
    /** Save real files the renderer already has paths for (drag & drop). */
    attach(paths: string[]): Promise<DesktopAttachmentSaveResult>;
    /** Resolve a dropped File to its real path inside the sandboxed renderer. */
    fromFile(file: { name: string; size: number; type: string }): string | null;
    list(): Promise<DesktopAttachmentView[]>;
    preview(id: string): Promise<DesktopAttachmentPreview | null>;
    remove(id: string): Promise<boolean>;
  };
  /** Mobile companion: relay connection, pairing, notifications, devices. */
  companion: {
    status(): Promise<CompanionView>;
    createPairing(): Promise<CompanionPairingView>;
    decidePairing(req: { claimId: string; decision: 'APPROVE' | 'REJECT' }): Promise<{ ok: boolean; error?: string }>;
    setNotificationPref(req: { type: string; enabled: boolean }): Promise<{ ok: boolean; error?: string }>;
    connect(): Promise<{ ok: boolean; detail: string }>;
    disconnect(): Promise<{ ok: boolean; detail: string }>;
    setPermissions(req: CompanionPermissionsRequest): Promise<{ ok: boolean; error?: string }>;
    revoke(req: CompanionRevokeRequest): Promise<{ ok: boolean; error?: string }>;
    /** Secure file transfer: one user-selected file to one paired device. */
    sendFile(req: { deviceId: string; name: string; data: ArrayBuffer | Uint8Array }): Promise<{ ok: boolean; status?: string; error?: string }>;
    markRead(req: CompanionReadRequest): Promise<{ ok: boolean; removed: number }>;
  };
  /** Subscribe to runtime events. Returns an unsubscribe function. */
  onEvent(listener: (event: DesktopEvent) => void): () => void;
}
