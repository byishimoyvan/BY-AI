import { BrowserWindow, dialog, ipcMain, IpcMainInvokeEvent } from 'electron';
import type { BYAIRuntime } from '@by-ai-lab/runtime';
import {
  AgentMode,
  BootstrapView,
  ConversationMessageView,
  ConversationSummaryView,
  ConversationView,
  DesktopEvent,
  IPC,
  ProjectView,
  RuntimeStatusView,
  SecurityView,
  ToolView,
  VoiceView,
  WakeMode,
} from '../shared/contract';
import { getRuntime } from './runtime-host';
import { AgentBridge } from './agent-bridge';
import { bootLog, pushBootLog } from './boot-log';
import { detectModels, OrchestratorEngine, probeHardware } from '@by-ai-lab/orchestrator';
import {
  attachmentManager,
  displayNameFor,
  toAttachmentView,
} from './attachment-store';
import type {
  AgentKitTaskView,
  DesktopAttachmentPreview,
  DesktopAttachmentSaveResult,
  DesktopAttachmentView,
} from '../shared/contract';
import {
  BY_HOMIE_PORT,
  toAgentKitTaskView,
  toApprovals,
  toAudit,
  toConversation,
  toConversationMessage,
  toDoctorChecks,
  toIdentity,
  toProjects,
  toSecurity,
  toStatus,
  toTasks,
  toTools,
  toVoice,
} from './views';
import {
  asApprovalDecision,
  asApprovalId,
  asAttachment,
  asBoolean,
  asBoundedInt,
  asCompanionPermissions,
  asConversationId,
  asDecision,
  asDeviceId,
  asFileId,
  asMessageRole,  asMode,
  asNotificationIds,
  asProjectName,
  asRecord,
  asString,
  asStringArray,
  asToken,
  asWakeMode,
} from './validate';

type GetWindow = () => BrowserWindow | null;

let getWindow: GetWindow = () => null;

interface ScanSummary {
  generatedAt: string;
  host: string;
  user: string;
  platform: string;
  firewall: { status: string };
}

let lastScan: ScanSummary | null = null;

/** Sends one event to the window. The renderer only ever sees this channel. */
export function broadcast(event: DesktopEvent): void {
  const win = getWindow();
  if (!win || win.isDestroyed()) return;
  win.webContents.send(IPC.event, event);
}

/** Only this window's own webContents may call the bridge. */
function assertTrustedSender(event: IpcMainInvokeEvent): void {
  const win = getWindow();
  if (!win || win.isDestroyed() || event.sender !== win.webContents) {
    throw new Error('BY AI desktop rejected an IPC call from an unknown sender.');
  }
}

function handle<A, R>(channel: string, fn: (payload: A, runtime: BYAIRuntime) => Promise<R> | R): void {
  ipcMain.handle(channel, async (event, payload: unknown) => {
    assertTrustedSender(event);
    try {
      const runtime = await getRuntime();
      return await fn(payload as A, runtime);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      pushBootLog('error', `${channel} failed: ${message}`);
      broadcast({ type: 'error', scope: channel, message });
      throw new Error(message);
    }
  });
}

async function refreshApprovals(runtime: BYAIRuntime): Promise<void> {
  const records = await runtime.approval.findPendingForUser(runtime.localUserId);
  broadcast({ type: 'approvals.changed', approvals: toApprovals(records as unknown as Array<Record<string, unknown>>) });
}

async function securityView(runtime: BYAIRuntime, forceScan: boolean): Promise<SecurityView> {
  if (forceScan || !lastScan) {
    const scan = await runtime.scanSecurity();
    lastScan = {
      generatedAt: scan.generatedAt,
      host: scan.host,
      user: scan.user,
      platform: scan.platform,
      firewall: { status: scan.firewall.status },
    };
  }
  const peer = await runtime.detectPeerOnPort(BY_HOMIE_PORT);
  const pendingApprovals = await runtime.security.pendingApprovals();
  return toSecurity(runtime, peer, lastScan, pendingApprovals);
}

export function registerIpc(resolveWindow: GetWindow, resolveBridge: () => AgentBridge | null): void {
  getWindow = resolveWindow;

  // ---- Phase 11: mobile companion ---------------------------------------
  handle<unknown, import('../shared/contract').CompanionView>(IPC.invoke.companionStatus, async (_p, runtime) => {
    const state = runtime.companion.getState();
    return {
      connection: state.connection,
      connectedAt: state.connectedAt,
      lastError: state.lastError,
      relayUrl: state.relayUrl,
      devices: state.devices,
      notifications: state.notifications.map(toCompanionNotificationView),
    };
  });

  handle<unknown, import('../shared/contract').CompanionPairingView>(IPC.invoke.companionPairingCreate, async (_p, runtime) => {
    const pairing = await runtime.companion.createPairing();
    const relayUrl = pairing.relayBaseUrl ?? '';
    const payload = relayUrl ? `${relayUrl}|${pairing.code}` : pairing.code;
    const QRCode = require('qrcode') as typeof import('qrcode');
    const qrSvg = await new Promise<string>((resolve, reject) => {
      QRCode.toString(payload, { type: 'svg', margin: 1, width: 240 }, (err: Error | null | undefined, svg: string) =>
        err ? reject(err) : resolve(svg)
      );
    });
    return {
      code: pairing.code,
      expiresAt: pairing.expiresAt,
      ttlSeconds: pairing.ttlSeconds,
      qrSvg,
      payload,
    };
  });

  // NEW DEVICE REQUEST decision: the relay registers the phone only after
  // this explicit desktop approval (spec section 3).
  handle<unknown, { ok: boolean; error?: string }>(IPC.invoke.companionPairingDecide, async (payload, runtime) => {
    const rec = asRecord(payload, 'request');
    const claimId = asDeviceId(rec.claimId);
    const decision = rec.decision === 'APPROVE' ? 'APPROVE' : rec.decision === 'REJECT' ? 'REJECT' : undefined;
    if (!decision) return { ok: false, error: 'decision must be APPROVE or REJECT' };
    return runtime.companion.decidePairing(claimId, decision);
  });

  // Notification category toggles (spec 11): persisted and audited.
  handle<unknown, { ok: boolean; error?: string }>(IPC.invoke.companionNotificationPref, async (payload, runtime) => {
    const rec = asRecord(payload, 'request');
    const type = typeof rec.type === 'string' ? rec.type : '';
    const enabled = rec.enabled === true;
    const ok = runtime.companion.setNotificationPreference(type as never, enabled);
    return ok ? { ok: true } : { ok: false, error: 'unknown notification type' };
  });

  handle<unknown, { ok: boolean; detail: string }>(IPC.invoke.companionConnect, async (_p, runtime) => runtime.companion.connect());
  handle<unknown, { ok: boolean; detail: string }>(IPC.invoke.companionDisconnect, async (_p, runtime) => {
    runtime.companion.stop();
    return { ok: true, detail: 'Companion connection stopped.' };
  });

  handle<unknown, { ok: boolean; error?: string }>(IPC.invoke.companionDevicePermissions, async (payload, runtime) => {
    const rec = asRecord(payload, 'request');
    const deviceId = asDeviceId(rec.deviceId);
    const permissions = asCompanionPermissions(rec.permissions);
    const ok = runtime.companion.setPermissions(deviceId, permissions as never);
    return ok ? { ok: true } : { ok: false, error: 'Unknown device.' };
  });

  handle<unknown, { ok: boolean; error?: string }>(IPC.invoke.companionDeviceRevoke, async (payload, runtime) => {
    const rec = asRecord(payload, 'request');
    const deviceId = asDeviceId(rec.deviceId);
    const ok = runtime.companion.revokeDevice(deviceId);
    return ok ? { ok: true } : { ok: false, error: 'Unknown device.' };
  });

  // Secure file transfer: ONE user-selected file, ONE explicitly chosen
  // destination. The renderer passes only { deviceId, name, ArrayBuffer };
  // consent, hashing, chunking and audit happen in the main process.
  handle<unknown, { ok: boolean; status?: string; error?: string; friendly?: string }>(IPC.invoke.companionSendFile, async (payload, runtime) => {
    const rec = asRecord(payload, 'request');
    const deviceId = asDeviceId(rec.deviceId);
    const name = typeof rec.name === 'string' ? rec.name : '';
    const raw = rec.data;
    if (!name) return { ok: false, error: 'A file name is required.' };
    if (!(raw instanceof ArrayBuffer) && !ArrayBuffer.isView(raw)) {
      return { ok: false, error: 'File data must be provided as bytes.' };
    }
    const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    const result = await runtime.companion.sendFile({ toDeviceId: deviceId, filename: name, bytes });
    return { ok: result.ok, status: result.status, error: result.friendly ?? result.error };
  });

  handle<unknown, { ok: boolean; removed: number }>(IPC.invoke.companionNotificationsRead, async (payload, runtime) => {
    const rec = asRecord(payload, 'request');
    const removed = runtime.companion.markNotificationsRead(asNotificationIds(rec.ids));
    return { ok: true, removed };
  });

  handle<unknown, BootstrapView>(IPC.invoke.bootstrap, async (_p, runtime) => {
    const [status, doctor, projects, tools, approvals, voice, ai] = await Promise.all([
      runtime.status(),
      runtime.doctor(),
      runtime.projects.list(),
      runtime.toolList(),
      runtime.approval.findPendingForUser(runtime.localUserId),
      runtime.voiceStatus(),
      runtime.aiProviderResolution(),
    ]);
    const security = await securityView(runtime, false);
    return {
      identity: toIdentity(runtime),
      status: toStatus(status),
      doctor: toDoctorChecks(doctor),
      projects: toProjects(projects),
      tools: toTools(tools),
      approvals: toApprovals(approvals as unknown as Array<Record<string, unknown>>),
      security,
      voice: toVoice(voice),
      tasks: toTasks(runtime.state.get<Array<Record<string, unknown>>>('tasks', [])),
      audit: toAudit(runtime.audit.list(25) as unknown as Array<Record<string, unknown>>),
      aiEngine: {
        label: ai.label,
        reason: ai.reason,
        model: runtime.config.ai.model || '(none)',
      },
      bootLog: bootLog().map((l) => `[${l.level.toUpperCase()}] ${l.text}`),
    };
  });

  handle<unknown, RuntimeStatusView>(IPC.invoke.runtimeStatus, async (_p, runtime) => toStatus(await runtime.status()));
  handle<unknown, Awaited<ReturnType<BYAIRuntime['doctor']>>>(IPC.invoke.runtimeDoctor, async (_p, runtime) =>
    toDoctorChecks(await runtime.doctor())
  );
  handle<unknown, Record<string, string>>(IPC.invoke.runtimeConfig, async (_p, runtime) => runtime.configSummary());
  handle<unknown, ToolView[]>(IPC.invoke.runtimeTools, async (_p, runtime) => toTools(await runtime.toolList()));

  // ---- Phase 75: autonomous agent toolkit (advanced surface) ----------------
  handle<unknown, Array<{ id: string; name: string; description: string; category: string; permission: string; reversible: boolean; parallelizable: boolean }>>(
    IPC.invoke.agentTools,
    async (_p, runtime) => runtime.agentRuntime().getAvailableTools()
  );
  handle<unknown, AgentKitTaskView>(IPC.invoke.agentRun, async (payload, runtime) => {
    const rec = asRecord(payload, 'request');
    const request = typeof rec.request === 'string' ? rec.request.trim() : '';
    if (!request) throw new Error('Agent request is required.');
    if (request.length > 2000) throw new Error('Agent request is too long.');
    const dryRun = rec.dryRun === true;
    const result = await runtime.agentRuntime().executeTask(request, { dryRun });
    return toAgentKitTaskView(result);
  });
  handle<unknown, AgentKitTaskView[]>(IPC.invoke.agentHistory, async (_p, runtime) =>
    runtime
      .agentRuntime()
      .getTaskHistory()
      .map((h) => ({
        taskId: h.taskId,
        status: h.status as AgentKitTaskView['status'],
        summary: h.goal,
        steps: [],
        artifacts: [],
        verification: null,
        warnings: [],
        errors: [],
        durationMs: h.durationMs,
        reversible: false,
      }))
  );

  handle<unknown, { hostname: string; os: string; arch: string; release: string; user: string }>(
    IPC.invoke.systemInfo,
    async (_p, runtime) => {
      const info = await runtime.system.info.info();
      return {
        hostname: info.hostname,
        os: `${info.os} ${info.version}`,
        arch: info.arch,
        release: info.version,
        user: info.user,
      };
    }
  );

  handle<unknown, ProjectView[]>(IPC.invoke.projectsList, async (_p, runtime) => {
    const projects = toProjects(await runtime.projects.list());
    broadcast({ type: 'projects.changed', projects });
    return projects;
  });

  handle<unknown, ProjectView & { fileList: string[] }>(IPC.invoke.projectsInspect, async (payload, runtime) => {
    const req = asRecord(payload, 'request');
    const info = await runtime.projects.inspect(asProjectName(req.name));
    return {
      name: info.name,
      path: info.path,
      hasPackageJson: info.hasPackageJson,
      scripts: info.scripts,
      files: info.files,
      description: info.description,
      fileList: info.fileList.slice(0, 200),
    };
  });

  handle<unknown, SecurityView>(IPC.invoke.securitySummary, async (_p, runtime) => {
    const view = await securityView(runtime, false);
    broadcast({ type: 'security.changed', security: view });
    return view;
  });

  handle<unknown, SecurityView>(IPC.invoke.securityScan, async (_p, runtime) => {
    const view = await securityView(runtime, true);
    broadcast({ type: 'security.changed', security: view });
    return view;
  });

  handle<unknown, BootstrapView['approvals']>(IPC.invoke.approvalsList, async (_p, runtime) => {
    const records = await runtime.approval.findPendingForUser(runtime.localUserId);
    return toApprovals(records as unknown as Array<Record<string, unknown>>);
  });

  handle<unknown, { ok: boolean; status: string; error?: string }>(IPC.invoke.approvalsDecide, async (payload, runtime) => {
    const req = asRecord(payload, 'request');
    const id = asApprovalId(req.id);
    const decision = asApprovalDecision(req.decision);
    try {
      const record =
        decision === 'approve'
          ? await runtime.approval.approve(id, runtime.localUserId)
          : decision === 'reject'
            ? await runtime.approval.reject(id, runtime.localUserId)
            : await runtime.approval.cancel(id, runtime.localUserId);
      await refreshApprovals(runtime);
      return { ok: true, status: record.status };
    } catch (err) {
      return { ok: false, status: 'ERROR', error: err instanceof Error ? err.message : String(err) };
    }
  });

  handle<unknown, VoiceView>(IPC.invoke.voiceStatus, async (_p, runtime) => {
    const view = toVoice(await runtime.voiceStatus());
    broadcast({ type: 'voice.changed', voice: view });
    return view;
  });

  handle<unknown, { ok: boolean; detail: string; state: string }>(IPC.invoke.voiceMic, async (payload, runtime) => {
    const req = asRecord(payload, 'request');
    const enabled = asBoolean(req.enabled, 'enabled');
    const voice = runtime.voice();
    if (enabled) {
      const result = await voice.on();
      if (result.ok) pushBootLog('info', `microphone granted: ${result.detail}`);
      const view = toVoice(await runtime.voiceStatus());
      broadcast({ type: 'voice.changed', voice: view });
      return { ok: result.ok, detail: result.detail, state: view.micState };
    }
    await voice.off();
    const view = toVoice(await runtime.voiceStatus());
    broadcast({ type: 'voice.changed', voice: view });
    return { ok: true, detail: 'Microphone released. BY AI stops capturing audio.', state: view.micState };
  });

  handle<unknown, { transcript: string; confidence: number; detail: string }>(
    IPC.invoke.voiceListen,
    async (payload, runtime) => {
      const req = asRecord(payload ?? {}, 'request');
      const timeoutMs = asBoundedInt(req.timeoutMs, 'timeoutMs', 1000, 30_000, 8000);
      return runtime.voice().listen(timeoutMs);
    }
  );

  handle<unknown, { ok: boolean; detail: string }>(IPC.invoke.voiceSpeak, async (payload, runtime) => {
    const req = asRecord(payload, 'request');
    const text = asString(req.text, 'text', 2000);
    return runtime.voice().say(text);
  });

  handle<unknown, { mode: string; detail: string; error?: string }>(IPC.invoke.voiceWakeMode, async (payload, runtime) => {
    const req = asRecord(payload, 'request');
    const mode: WakeMode = asWakeMode(req.mode);
    try {
      const result = runtime.setWakeMode(mode);
      const view = toVoice(await runtime.voiceStatus());
      broadcast({ type: 'voice.changed', voice: view });
      return { mode: result.mode, detail: result.detail };
    } catch (err) {
      return { mode, detail: '', error: err instanceof Error ? err.message : String(err) };
    }
  });

  handle<unknown, BootstrapView['tasks']>(IPC.invoke.tasksList, async (_p, runtime) =>
    toTasks(runtime.state.get<Array<Record<string, unknown>>>('tasks', []))
  );

  handle<unknown, BootstrapView['audit']>(IPC.invoke.auditRecent, async (_p, runtime) =>
    toAudit(runtime.audit.list(25) as unknown as Array<Record<string, unknown>>)
  );

  handle<unknown, { ok: boolean; taskId?: string; status?: string; response?: string; error?: string }>(
    IPC.invoke.agentSend,
    async (payload, _runtime) => {
      const req = asRecord(payload, 'request');
      const text = asString(req.text, 'message', 8000);
      const mode: AgentMode = asMode(req.mode);
      const bridge = resolveBridge();
      if (!bridge) throw new Error('The agent bridge is not ready yet.');
      const attachments = asAttachmentRefs(req.attachments);
      return bridge.send(text, mode, attachments);
    }
  );

  handle<unknown, { ok: boolean }>(IPC.invoke.agentDecide, async (payload) => {
    const req = asRecord(payload, 'request');
    const token = asToken(req.token);
    const decision = asDecision(req.decision);
    const bridge = resolveBridge();
    if (!bridge) throw new Error('The agent bridge is not ready yet.');
    return bridge.decide({ token, decision });
  });

  handle<unknown, { ok: boolean; detail: string }>(IPC.invoke.agentCancel, async () => {
    const bridge = resolveBridge();
    if (!bridge) return { ok: false, detail: 'The agent bridge is not ready yet.' };
    const result = bridge.cancel();
    broadcast({ type: 'agent.cancelled', runId: '' });
    return result;
  });

  // ---------------------------------------------------------------------------
  // Conversations: durable chat history, stored in the workspace.
  // ---------------------------------------------------------------------------

  handle<unknown, ConversationSummaryView[]>(IPC.invoke.conversationList, async (_p, runtime) =>
    runtime.conversationList()
  );

  handle<unknown, ConversationView | null>(IPC.invoke.conversationGet, async (payload, runtime) => {
    const req = asRecord(payload, 'request');
    const id = asConversationId(req.id);
    const record = await runtime.conversationGet(id);
    return record ? toConversation(record) : null;
  });

  handle<unknown, ConversationView>(IPC.invoke.conversationCreate, async (payload, runtime) => {
    const req = asRecord(payload ?? {}, 'request');
    const title = req.title === undefined || req.title === null ? undefined : asString(req.title, 'title', 200);
    return toConversation(await runtime.conversationCreate(title));
  });

  handle<unknown, ConversationMessageView>(IPC.invoke.conversationAppend, async (payload, runtime) => {
    const req = asRecord(payload, 'request');
    const id = asConversationId(req.id);
    const message = await runtime.conversationAppend(id, {
      role: asMessageRole(req.role),
      content: typeof req.content === 'string' ? req.content : '',
      taskId: typeof req.taskId === 'string' ? req.taskId.slice(0, 64) : null,
      attachments: Array.isArray(req.attachments)
        ? req.attachments.slice(0, 20).map((a) => asAttachment(a))
        : [],
    });
    return toConversationMessage(message);
  });

  handle<unknown, ConversationView>(IPC.invoke.conversationRename, async (payload, runtime) => {
    const req = asRecord(payload, 'request');
    const id = asConversationId(req.id);
    return toConversation(await runtime.conversationRename(id, asString(req.title, 'title', 200)));
  });

  handle<unknown, boolean>(IPC.invoke.conversationDelete, async (payload, runtime) => {
    const req = asRecord(payload, 'request');
    return runtime.conversationDelete(asConversationId(req.id));
  });

  handle<unknown, ConversationSummaryView[]>(IPC.invoke.conversationSearch, async (payload, runtime) => {
    const req = asRecord(payload, 'request');
    const query = typeof req.query === 'string' ? req.query.slice(0, 200) : '';
    return runtime.conversationSearch(query);
  });

  handle<unknown, string>(IPC.invoke.conversationExport, async (payload, runtime) => {
    const req = asRecord(payload, 'request');
    return runtime.conversationExport(asConversationId(req.id));
  });

  // ---------------------------------------------------------------------------
  // Phase 9: Local AI (Ollama) management.
  // ---------------------------------------------------------------------------

  const toLocalAiView = async (runtime: BYAIRuntime): Promise<import('../shared/contract').LocalAiView> => {
    const s = await runtime.localModelStatus();
    const catalog = runtime.modelCatalog();
    // Phase 74: the orchestrator's full plan for a representative GENERAL
    // request, computed from real probes + the same engine the CLI uses. It is
    // a plan preview (selection + strategy), NOT a claim the model already
    // answered anything.
    let orchestration: import('../shared/contract').LocalOrchestrationView | undefined;
    try {
      const REQUEST = 'Explain how a database index works';
      const detected = await detectModels({
        ollama: async () => ({
          serverRunning: s.serverRunning,
          models: s.models.map((m) => ({
            name: m.name,
            sizeBytes: m.sizeBytes,
            parameterSize: m.parameterSize,
            vision: m.vision,
            embeddings: m.embeddings,
          })),
        }),
        catalog: (name) => {
          const entry = catalog.find((c) => c.name.toLowerCase() === name.toLowerCase());
          return entry ? { vision: entry.vision ?? false, embeddings: entry.embeddings ?? false } : undefined;
        },
        selected: () => runtime.selectedLocalModel(),
      });
      const engine = new OrchestratorEngine({
        detected: detected.models,
      });
      const { profile, plan, provenance } = await engine.inspect(
        { text: REQUEST, category: 'NORMAL_AI', attachments: [], conversationContext: [] },
        { preferredModel: runtime.selectedLocalModel() }
      );
      const hw = await probeHardware();
      const roster = engine.registry.profiles.map((p) => ({
        model: p.modelName,
        role: p.role,
        ready: p.reachable,
        estGB: p.estimatedMemoryGB ?? null,
        vision: p.vision,
        embeddings: p.embeddings,
      }));
      const chosen = plan.steps[0]?.model ?? null;
      orchestration = {
        requestText: REQUEST,
        category: profile.category,
        taskType: profile.taskType,
        complexity: profile.complexity,
        needs: [
          profile.requiresVision ? 'vision' : '',
          profile.requiresCoding ? 'coding' : '',
          profile.requiresReasoning ? 'reasoning' : '',
          profile.requiresEmbeddings ? 'embeddings' : '',
        ].filter(Boolean),
        chosen,
        reason: chosen
          ? plan.steps[0]?.role.toLowerCase() ?? 'selected'
          : plan.noneReason ?? 'no compatible model',
        modelSource: 'orchestrator',
        eligible: plan.steps.map((st) => st.model),
        steps: plan.steps.map((st) => ({ role: st.role, model: st.model })),
        embeddingModel: plan.embeddingModel,
        deEscalated: plan.deEscalated,
        roster,
        hardware: {
          os: hw.os,
          ramGB: hw.ramGB,
          ramUsedRatio: hw.ramUsedRatio,
          gpu: hw.gpu ?? null,
        },
        provenance,
      };
    } catch {
      orchestration = undefined;
    }
    return {
      serverRunning: s.serverRunning,
      managedByApp: s.managedByApp,
      owner: s.owner,
      baseUrl: s.baseUrl,
      installed: s.installed,
      binaryPath: s.binaryPath,
      binaryVersion: s.binaryVersion,
      models: s.models.map((m) => ({
        name: m.name,
        sizeBytes: m.sizeBytes,
        parameterSize: m.parameterSize,
        quantization: m.quantization,
        vision: m.vision,
        embeddings: m.embeddings,
        modifiedAt: m.modifiedAt,
      })),
      modelCount: s.modelCount,
      selectedModel: s.selectedModel,
      defaultModel: runtime.selectedLocalModel(),
      detail: s.detail,
      problems: s.problems,
      busy: s.busy,
      lastError: s.lastError,
      orchestration,
    };
  };

  handle<unknown, import('../shared/contract').LocalAiView>(IPC.invoke.localAiStatus, async (_p, runtime) =>
    toLocalAiView(runtime)
  );

  handle<unknown, import('../shared/contract').CatalogModelView[]>(IPC.invoke.localAiCatalog, async (_p, runtime) =>
    runtime.modelCatalog().map((c) => ({
      name: c.name,
      label: c.label,
      approxBytes: c.approxBytes,
      vision: c.vision,
      embeddings: c.embeddings,
      note: c.note,
    }))
  );

  handle<unknown, import('../shared/contract').LocalAiView>(IPC.invoke.localAiInstall, async (_p, runtime) => {
    await runtime.localModelInstall((p) =>
      broadcast({
        type: 'localai.progress',
        progress: {
          kind: 'download',
          status: p.done ? (p.error ? 'failed' : 'done') : 'downloading',
          percent: p.percent,
          receivedBytes: p.receivedBytes,
          totalBytes: p.totalBytes,
          done: p.done,
          error: p.error,
        },
      })
    );
    return toLocalAiView(runtime);
  });

  handle<unknown, import('../shared/contract').LocalAiView>(IPC.invoke.localAiStart, async (_p, runtime) => {
    const view = await toLocalAiView(runtime);
    return runtime.localModelStart().then(() => toLocalAiView(runtime)).catch((err: unknown) => {
      pushBootLog('error', `local AI start failed: ${errText(err)}`);
      return view;
    });
  });

  handle<unknown, import('../shared/contract').LocalAiView>(IPC.invoke.localAiStop, async (_p, runtime) =>
    runtime.localModelStop().then(() => toLocalAiView(runtime))
  );

  handle<unknown, { ok: boolean; appeared: boolean; status: import('../shared/contract').LocalAiView; error?: string }>(
    IPC.invoke.localAiPull,
    async (payload, runtime) => {
      const req = asRecord(payload, 'request');
      const model = asString(req.model, 'model', 120);
      try {
        const result = await runtime.localModelPull(model, (p) =>
          broadcast({
            type: 'localai.progress',
            progress: {
              kind: 'pull',
              model,
              status: p.status,
              percent: p.percent,
              done: p.done,
              error: p.error,
            },
          })
        );
        return { ok: true, appeared: result.appeared, status: await toLocalAiView(runtime) };
      } catch (err) {
        return { ok: false, appeared: false, status: await toLocalAiView(runtime), error: errText(err) };
      }
    }
  );

  handle<unknown, import('../shared/contract').LocalAiView>(IPC.invoke.localAiRemove, async (payload, runtime) => {
    const req = asRecord(payload, 'request');
    const model = asString(req.model, 'model', 120);
    await runtime.localModelRemove(model);
    return toLocalAiView(runtime);
  });

  handle<unknown, { ok: boolean; installed: boolean; detail: string }>(IPC.invoke.localAiSelect, async (payload, runtime) => {
    const req = asRecord(payload, 'request');
    const model = asString(req.model, 'model', 120);
    return runtime.selectLocalModel(model);
  });

  handle<unknown, { ok: boolean; model?: string; response: string; detail: string }>(IPC.invoke.localAiTest, async (_p, runtime) =>
    runtime.localModelInferenceTest()
  );

  handle<unknown, { transcript: string; confidence: number; detail: string }>(IPC.invoke.agentTranscribe, async (payload, runtime) => {
    const req = asRecord(payload ?? {}, 'request');
    const timeoutMs = asBoundedInt(req.timeoutMs, 'timeoutMs', 1000, 30_000, 8000);
    return runtime.voice().listen(timeoutMs);
  });

  // ---------------------------------------------------------------------------
  // Phase 73: fast local file attachments with previews. Every stored file goes
  // through the attachments package (validation, streaming hash, safe paths).
  // ---------------------------------------------------------------------------

  /** Save a bounded list of already-resolved file paths into the store. */
  const savePaths = async (paths: string[]): Promise<DesktopAttachmentSaveResult> => {
    const mgr = attachmentManager();
    const saved: DesktopAttachmentView[] = [];
    const rejected: Array<{ name: string; reason: string }> = [];
    for (const filePath of paths.slice(0, 10)) {
      const name = displayNameFor(filePath);
      const result = await mgr.save(
        { kind: 'file', name, sourcePath: filePath },
        {
          onProgress: (percent) => {
            broadcast({ type: 'files.attached', file: { name, percent, saved: false } });
          },
        }
      );
      if (result.ok) {
        const view = toAttachmentView(result.file);
        saved.push(view);
        broadcast({ type: 'files.attached', file: { name, percent: 100, saved: true } });
      } else {
        rejected.push({ name, reason: result.reason });
        broadcast({ type: 'files.attached', file: { name, percent: 0, saved: false, error: result.reason } });
      }
    }
    return { saved, rejected };
  };

  handle<unknown, DesktopAttachmentSaveResult>(IPC.invoke.filesPick, async (_p) => {
    const win = getWindow();
    if (!win) return { saved: [], rejected: [{ name: '', reason: 'Window unavailable.' }] };
    const result = await dialog.showOpenDialog(win, {
      title: 'Attach files to BY AI',
      buttonLabel: 'Attach',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'All supported files', extensions: [] }],
    });
    if (result.canceled || result.filePaths.length === 0) return { saved: [], rejected: [] };
    return savePaths(result.filePaths);
  });

  handle<unknown, DesktopAttachmentSaveResult>(IPC.invoke.filesAttach, async (payload) => {
    const req = asRecord(payload, 'request');
    return savePaths(asStringArray(req.paths, 'paths', 10));
  });

  handle<unknown, DesktopAttachmentView[]>(IPC.invoke.filesList, async (_p) =>
    (await attachmentManager().list()).map((f) => toAttachmentView(f))
  );

  handle<unknown, DesktopAttachmentPreview | null>(IPC.invoke.filesPreview, async (payload) => {
    const req = asRecord(payload, 'request');
    return (await attachmentManager().preview(asFileId(req.id))) as DesktopAttachmentPreview | null;
  });

  handle<unknown, boolean>(IPC.invoke.filesRemove, async (payload) => {
    const req = asRecord(payload, 'request');
    return attachmentManager().remove(asFileId(req.id));
  });
}

/**
 * The renderer may only reference files the store already owns: only the id and
 * the display name are trusted, never a path coming from the renderer. The
 * bridge resolves the stored path itself.
 */
function asAttachmentRefs(
  value: unknown
): Array<{ id: string; name: string }> {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('attachments must be an array.');
  return value.slice(0, 20).map((item) => {
    const rec = asRecord(item, 'attachment');
    return { id: asFileId(rec.id), name: asString(rec.name, 'attachment name', 260) };
  });
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function toCompanionNotificationView(n: import('@by-ai-lab/companion').RelayNotification): import('../shared/contract').CompanionNotificationView {
  return {
    id: n.id,
    type: n.type,
    severity: n.severity,
    title: n.title,
    body: n.body,
    createdAt: n.createdAt,
    deviceName: n.deviceName,
    sensitive: n.sensitive,
    groupCount: n.groupCount,
  };
}
