import { contextBridge, ipcRenderer, IpcRendererEvent, webUtils } from 'electron';
import { ByAiBridge, BootstrapView, DesktopEvent, IPC, ConversationAppendRequest } from '../shared/contract';

/**
 * BY AI desktop preload bridge.
 *
 * This is the security boundary. The renderer runs sandboxed with
 * `contextIsolation: true` and `nodeIntegration: false`; it never sees
 * `ipcRenderer`, `require`, `fs`, `child_process` or a terminal. It only sees
 * the frozen `byai` object below, whose methods map 1:1 to a validated
 * handler in the main process.
 *
 * The bridge deliberately exposes NO raw shell or filesystem primitive. Files
 * and commands can only be reached through the BY AI agent, which is gated by
 * the existing permission + approval layer.
 */
const EVENT_CHANNEL = IPC.event;
const INVOKE_CHANNELS: readonly string[] = Object.freeze(Object.values(IPC.invoke));

function invoke<T>(channel: string, payload?: unknown): Promise<T> {
  if (!INVOKE_CHANNELS.includes(channel)) {
    return Promise.reject(new Error(`BY AI desktop: channel '${channel}' is not allowed.`));
  }
  return ipcRenderer.invoke(channel, payload) as Promise<T>;
}

/**
 * Reads a value the main process passed through `additionalArguments`. This is
 * the only channel by which launch-time configuration reaches a sandboxed
 * renderer, and it carries no secrets.
 */
function argValue(prefix: string): string {
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
}

/** Decodes the base64 auto-send prompt supplied by the main process. */
function argTextB64(prefix: string): string {
  const raw = argValue(prefix);
  if (!raw) return '';
  try {
    return Buffer.from(raw, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

const bridge: ByAiBridge = {
  app: 'BY AI',
  apiVersion: 1,
  autoSend: argTextB64('--byai-auto-send-b64='),

  identity: () => invoke<BootstrapView>(IPC.invoke.bootstrap).then((b) => b.identity),

  bootstrap: () => invoke('byai:bootstrap'),

  runtime: {
    status: () => invoke(IPC.invoke.runtimeStatus),
    doctor: () => invoke(IPC.invoke.runtimeDoctor),
    config: () => invoke(IPC.invoke.runtimeConfig),
    tools: () => invoke(IPC.invoke.runtimeTools),
    systemInfo: () => invoke(IPC.invoke.systemInfo),
  },

  projects: {
    list: () => invoke(IPC.invoke.projectsList),
    inspect: (name: string) => invoke(IPC.invoke.projectsInspect, { name }),
  },

  security: {
    summary: () => invoke(IPC.invoke.securitySummary),
    scan: () => invoke(IPC.invoke.securityScan),
  },

  approvals: {
    list: () => invoke(IPC.invoke.approvalsList),
    decide: (req) => invoke(IPC.invoke.approvalsDecide, req),
  },

  voice: {
    status: () => invoke(IPC.invoke.voiceStatus),
    setMic: (req) => invoke(IPC.invoke.voiceMic, req),
    listen: (req) => invoke(IPC.invoke.voiceListen, req ?? {}),
    speak: (req) => invoke(IPC.invoke.voiceSpeak, req),
    setWakeMode: (req) => invoke(IPC.invoke.voiceWakeMode, req),
  },

  tasks: {
    list: () => invoke(IPC.invoke.tasksList),
  },

  audit: {
    recent: () => invoke(IPC.invoke.auditRecent),
  },

  agent: {
    send: (req) => invoke(IPC.invoke.agentSend, req),
    decide: (req) => invoke(IPC.invoke.agentDecide, req),
    cancel: () => invoke(IPC.invoke.agentCancel),
  },

  agentKit: {
    tools: () => invoke(IPC.invoke.agentTools),
    run: (req) => invoke(IPC.invoke.agentRun, req),
    history: () => invoke(IPC.invoke.agentHistory),
  },

  conversations: {
    list: () => invoke(IPC.invoke.conversationList),
    get: (id: string) => invoke(IPC.invoke.conversationGet, { id }),
    create: (title?: string) => invoke(IPC.invoke.conversationCreate, { title }),
    append: (id: string, req: ConversationAppendRequest) => invoke(IPC.invoke.conversationAppend, { id, ...req }),
    rename: (id: string, title: string) => invoke(IPC.invoke.conversationRename, { id, title }),
    remove: async (id: string) => ({ ok: Boolean(await invoke(IPC.invoke.conversationDelete, { id })) }),
    search: (query: string) => invoke(IPC.invoke.conversationSearch, { query }),
    exportText: async (id: string) => ({ text: (await invoke(IPC.invoke.conversationExport, { id })) as string }),
  },

  localAi: {
    status: () => invoke(IPC.invoke.localAiStatus),
    catalog: () => invoke(IPC.invoke.localAiCatalog),
    install: () => invoke(IPC.invoke.localAiInstall),
    start: () => invoke(IPC.invoke.localAiStart),
    stop: () => invoke(IPC.invoke.localAiStop),
    pull: (req) => invoke(IPC.invoke.localAiPull, req),
    remove: (req) => invoke(IPC.invoke.localAiRemove, req),
    select: (req) => invoke(IPC.invoke.localAiSelect, req),
    test: () => invoke(IPC.invoke.localAiTest),
  },

  transcribe: (req) => invoke(IPC.invoke.agentTranscribe, req ?? {}),

  files: {
    pick: () => invoke(IPC.invoke.filesPick),
    attach: (paths: string[]) => invoke(IPC.invoke.filesAttach, { paths }),
    fromFile: (file) => {
      try {
        return webUtils.getPathForFile(file as unknown as File);
      } catch {
        return null;
      }
    },
    list: () => invoke(IPC.invoke.filesList),
    preview: (id: string) => invoke(IPC.invoke.filesPreview, { id }),
    remove: (id: string) => invoke(IPC.invoke.filesRemove, { id }),
  },

  companion: {
    status: () => invoke(IPC.invoke.companionStatus),
    createPairing: () => invoke(IPC.invoke.companionPairingCreate),
    decidePairing: (req: { claimId: string; decision: 'APPROVE' | 'REJECT' }) => invoke(IPC.invoke.companionPairingDecide, req),
    setNotificationPref: (req: { type: string; enabled: boolean }) => invoke(IPC.invoke.companionNotificationPref, req),
    connect: () => invoke(IPC.invoke.companionConnect),
    disconnect: () => invoke(IPC.invoke.companionDisconnect),
    setPermissions: (req) => invoke(IPC.invoke.companionDevicePermissions, req),
    revoke: (req) => invoke(IPC.invoke.companionDeviceRevoke, req),
    sendFile: (req) => invoke(IPC.invoke.companionSendFile, req),
    markRead: (req) => invoke(IPC.invoke.companionNotificationsRead, req),
  },

  onEvent(listener: (event: DesktopEvent) => void): () => void {
    if (typeof listener !== 'function') throw new TypeError('onEvent requires a function.');
    const wrapped = (_e: IpcRendererEvent, payload: DesktopEvent): void => {
      try {
        listener(payload);
      } catch (err) {
        console.error('[byai] event listener failed', err);
      }
    };
    ipcRenderer.on(EVENT_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(EVENT_CHANNEL, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('byai', Object.freeze(bridge));
