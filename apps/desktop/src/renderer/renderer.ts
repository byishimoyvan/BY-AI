import type {
  AgentMode,
  ApprovalPrompt,
  ByAiBridge,
  CatalogModelView,
  ConversationAttachmentView,
  ConversationSummaryView,
  ConversationView,
  DesktopAttachmentPreview,
  DesktopAttachmentView,
  DesktopEvent,
  LocalAiView,
  ProjectView,
  RuntimeIdentity,
  SecurityView,
  TaskView,
  VoiceView,
  WakeMode,
} from '../shared/contract';
import { applyMarkdown } from './markdown';

declare global {
  interface Window {
    byai: ByAiBridge;
  }
}

const byai = window.byai;

const el = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`BY AI desktop: missing element #${id}`);
  return node as T;
};

const transcript = el<HTMLDivElement>('transcript');
const input = el<HTMLTextAreaElement>('input');
const sendBtn = el<HTMLButtonElement>('btn-send');
const stopBtn = el<HTMLButtonElement>('btn-stop');
const micBtn = el<HTMLButtonElement>('btn-mic');
const micGlyph = el<HTMLSpanElement>('mic-glyph');
const listenBtn = el<HTMLButtonElement>('btn-listen');
const modeSel = el<HTMLSelectElement>('mode');
const wakeSel = el<HTMLSelectElement>('wake-mode');
const composerHint = el<HTMLDivElement>('composer-hint');
const taskNow = el<HTMLDivElement>('task-now');
const chatList = el<HTMLUListElement>('chat-list');
const chatSearch = el<HTMLInputElement>('chat-search');
const newChatBtn = el<HTMLButtonElement>('btn-new-chat');
const attachBtn = el<HTMLButtonElement>('btn-attach');
const attachStrip = el<HTMLDivElement>('attach-strip');
const previewOverlay = el<HTMLDivElement>('attach-preview-overlay');
const previewTitle = el<HTMLSpanElement>('attach-preview-title');
const previewBody = el<HTMLPreElement>('attach-preview-body');
const previewClose = el<HTMLButtonElement>('attach-preview-close');
const chatCurrent = el<HTMLSpanElement>('chat-current');
const pillAi = el<HTMLSpanElement>('pill-ai');
const consoleDot = document.querySelector('.console-head .dot') as HTMLDivElement | null;

type Speaker = 'user' | 'agent' | 'system' | 'error' | 'ok' | 'warn';

function node(tag: string, className?: string, text?: string): HTMLElement {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

function atBottom(): boolean {
  return transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 90;
}

// ---------------------------------------------------------------------------
// Clean experience (Phase 12): INTERNAL vs USER-FACING presentation.
//
// `print` renders USER-FACING lines only. `diag` records internal runtime,
// tool, task and debug information in the Developer Diagnostics drawer — it
// never appears in normal conversation unless Developer Mode is ON.
// ---------------------------------------------------------------------------

type DiagLevel = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';

interface DiagEntry {
  at: string;
  level: DiagLevel;
  who: string;
  text: string;
}

let devMode = localStorage.getItem('byai.devMode') === '1';
let diagEntries: DiagEntry[] = [];

/** Records internal information. Never renders in normal chat. */
function diag(level: DiagLevel, who: string, body?: string): void {
  diagEntries.push({ at: new Date().toISOString(), level, who, text: body ?? '' });
  if (diagEntries.length > 600) diagEntries.shift();
  // Live update only when the drawer is already open; boot-time calls run
  // before the drawer exists and are picked up when it opens.
  if (typeof diagCenter !== 'undefined' && !diagCenter.hidden) renderDiagList();
  if (devMode) {
    print(level === 'ERROR' ? 'error' : level === 'WARN' ? 'warn' : 'system', `DBG · ${who}`, body);
  }
}

/**
 * The startup placeholder (spec 25): a UI element, NOT a fake AI message.
 * It is removed the moment the user actually starts talking.
 */
function showWelcome(): void {
  const existing = document.getElementById('welcome-hero');
  if (existing) existing.remove();
  const hero = node('div', 'welcome-hero');
  hero.id = 'welcome-hero';
  hero.appendChild(node('div', 'welcome-brand', 'BY AI'));
  hero.appendChild(node('div', 'welcome-tag', 'Your AI. Your knowledge. Your control.'));
  hero.appendChild(node('div', 'welcome-ask', 'How can I help you today?'));
  const stick = atBottom();
  transcript.appendChild(hero);
  if (stick) transcript.scrollTop = transcript.scrollHeight;
}

function clearWelcome(): void {
  document.getElementById('welcome-hero')?.remove();
}

// -- simple user-facing status (spec 6): one indicator, never a panel --------

let statusEl: HTMLElement | null = null;

function showStatus(kind: string): void {
  if (!statusEl) {
    statusEl = node('div', 'status-line');
    const stick = atBottom();
    transcript.appendChild(statusEl);
    if (stick) transcript.scrollTop = transcript.scrollHeight;
  }
  statusEl.dataset.kind = kind;
  statusEl.textContent = kind;
  statusEl.scrollTop = 0;
  transcript.scrollTop = transcript.scrollHeight;
}

function clearStatus(): void {
  statusEl?.remove();
  statusEl = null;
}

/** Maps an internal tool name to an allowed user-facing status (spec 48/49). */
function statusForTool(tool: string): string {
  const t = tool.toLowerCase();
  if (/knowledge|search|retriev|memory/.test(t)) return 'SEARCHING';
  if (/read|file|pdf|extract|document/.test(t)) return 'READING';
  if (/image|vision|screenshot|photo/.test(t)) return 'ANALYZING';
  if (/security|scan|telemetry|firewall|login|network/.test(t)) return 'CHECKING';
  if (/download|pull/.test(t)) return 'DOWNLOADING';
  if (/upload/.test(t)) return 'UPLOADING';
  return 'RUNNING';
}

function print(speaker: Speaker, who: string, body?: string): HTMLElement {
  const wrap = node('div', `msg ${speaker}`);
  wrap.appendChild(node('span', 'who', who));
  const text = node('div', 'body');
  if (body) text.textContent = body;
  wrap.appendChild(text);
  const stick = atBottom();
  transcript.appendChild(wrap);
  if (stick) transcript.scrollTop = transcript.scrollHeight;
  return text;
}

function kv(dl: HTMLElement, rows: Array<[string, string, string?]>): void {
  dl.textContent = '';
  for (const [key, value, tone] of rows) {
    dl.appendChild(node('dt', undefined, key));
    dl.appendChild(node('dd', tone, value));
  }
}

// ------------------------------------------------------------------ state

let identity: RuntimeIdentity | null = null;
let busy = false;
let liveBody: HTMLElement | null = null;
let liveText = '';
let pendingApproval: ApprovalPrompt | null = null;
let micOn = false;
let speaking = false;
let lastApprovals: Array<{ id: string; tool: string; risk: string; status: string; createdAt: string; input: string }> = [];
let localAiView: LocalAiView | null = null;
let localAiCatalogRows: CatalogModelView[] = [];
/** Files attached to the next message (Phase 73). */
let pendingAttachments: DesktopAttachmentView[] = [];

function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** Map the stored kind to the conversation's smaller attachment vocabulary. */
function toConversationAttachments(views: DesktopAttachmentView[]): ConversationAttachmentView[] {
  return views.map((v) => ({
    path: v.path,
    name: v.name,
    kind: v.kind === 'image' ? 'image' : v.kind === 'pdf' ? 'pdf' : v.kind === 'text' || v.kind === 'code' ? 'file' : 'other',
    sizeBytes: v.sizeBytes,
  }));
}

// -------------------------------------------------------------- rendering

function setBusy(next: boolean): void {
  busy = next;
  input.disabled = next;
  sendBtn.disabled = next;
  attachBtn.disabled = next;
  stopBtn.disabled = !next;
  modeSel.disabled = next;
  taskNow.classList.toggle('running', next);
  if (consoleDot) consoleDot.classList.toggle('busy', next);
  if (next) {
    taskNow.textContent = 'Working…';
  } else {
    taskNow.textContent = 'Ready.';
  }
}

function renderIdentity(id: RuntimeIdentity): void {
  identity = id;
  // ---- Clean chrome (Phase 12): versions, paths and ports are internal and
  // live in Developer Diagnostics. The user sees calm, useful labels only.
  el('brand-sub').textContent = 'Your AI. Your knowledge. Your control.';
  el('sb-runtime').textContent = '● local runtime ready';
  el('sb-workspace').textContent = '';
  el('sb-electron').textContent = '';
  // Keeping the BY HOMIE protection notice: it is user-relevant safety info.
  el('sb-port').textContent = `BY HOMIE port ${id.byHomiePortProtected}: protected · never touched`;
  el('console-engine').textContent = '';
  el('pill-runtime').textContent = 'ONLINE';
  el('pill-runtime').dataset.state = 'ok';
  document.title = 'BY AI';
  // Technical identity goes to diagnostics. Build date makes a stale
  // install obvious at a glance (incident: a Sep-26 install shadowed newer
  // builds silently for two days).
  const built = id.buildDate && id.buildDate !== 'unknown' ? new Date(id.buildDate).toLocaleString() : 'unknown';
  diag('INFO', 'IDENTITY', `runtime ${id.runtimeLabel} · v${id.version}\nBUILD ${built}\nengine ${id.aiModel}${id.demoMode ? ' (DEMO MODE)' : ''}\nelectron ${id.electron} · chromium ${id.chrome} · node ${id.node}\nworkspace ${id.workspaceRoot}\nstate file ${id.stateFile}\napi port ${id.apiPort} · platform ${id.platform} ${id.arch}`);

  // Phase 75: agent toolkit visibility in Developer Diagnostics (read-only,
  // informational — actual runs happen through the CLI or a future panel).
  void byai.agentKit
    .tools()
    .then((tools) => {
      const byPermission = (p: string) => tools.filter((t) => t.permission === p).length;
      diag(
        'INFO',
        'AGENT TOOLS',
        `${tools.length} registered · ${byPermission('READ_ONLY')} read-only · ${byPermission('APPROVAL_REQUIRED')} approval-required · ${byPermission('BLOCKED')} blocked\n` +
          tools
            .slice(0, 10)
            .map((t) => `${t.id} [${t.permission}]`)            .join('\n') +
          (tools.length > 10 ? `\n… +${tools.length - 10} more` : '')
      );
    })
    .catch(() => {
      /* diagnostics only — never blocks boot */
    });
}

function renderProject(identity: RuntimeIdentity, projects: ProjectView[]): void {
  const names = projects.map((p) => p.name);
  const active = names[0] ?? '(none)';
  // No workspace/state-file paths in the panel (spec 46) — they are in
  // Developer Diagnostics under IDENTITY.
  kv(el<HTMLElement>('project-kv'), [
    ['NAME', active],
    ['PROJECTS', `${projects.length}${names.length ? ` (${names.join(', ')})` : ''}`],
    ['DATABASE', identity.demoMode ? 'demo mode active' : 'runtime-managed'],
  ]);
}

function renderSecurity(view: SecurityView): void {
  const pill = el('pill-security');
  if (view.byHomieDetected) {
    pill.textContent = 'PEER DETECTED · NOT TOUCHED';
    pill.dataset.state = 'warn';
  } else {
    pill.textContent = 'SECURITY ISOLATED';
    pill.dataset.state = 'ok';
  }
  const critical = view.alerts.filter((a) => a.severity === 'CRITICAL').length;
  kv(el<HTMLElement>('security-kv'), [
    ['FIREWALL', view.firewall, view.firewall === 'OK' ? 'ok' : view.firewall === 'UNKNOWN' ? '' : 'warn'],
    ['HOST', `${view.host} · ${view.user}`],
    ['PENDING OK', String(view.pendingApprovals), view.pendingApprovals > 0 ? 'warn' : 'ok'],
    ['ALERTS', `${view.alerts.length}${critical ? ` (${critical} critical)` : ''}`, critical ? 'fail' : ''],
    [
      `PORT ${view.byHomiePort}`,
      view.byHomieDetected ? 'BY HOMIE DETECTED — read-only, never touched' : 'free — reserved for BY HOMIE',
      view.byHomieDetected ? 'warn' : 'ok',
    ],
    ['SCANNED', view.scannedAt ? new Date(view.scannedAt).toLocaleTimeString() : 'not yet scanned'],
  ]);
  // Security alerts ARE user-relevant (spec 31) — keep them visible, but
  // without internal source identifiers when they are routine.
  const notable = view.alerts.filter((a) => a.severity !== 'INFO');
  if (notable.length) {
    print('warn', 'SECURITY', notable.map((a) => `${a.severity} — ${a.message}`).join('\n'));
  }
  diag('DEBUG', 'SECURITY', view.alerts.map((a) => `${a.severity} ${a.source}: ${a.message}`).join('\n') || 'no alerts');
}

function renderVoice(view: VoiceView): void {
  const pill = el('pill-voice');
  micOn = view.micState !== 'MIC_OFF';
  micBtn.dataset.on = String(micOn);
  micBtn.dataset.busy = 'false';
  micBtn.disabled = false;
  micGlyph.textContent = micOn ? 'MIC' : 'OFF';
  if (view.micState === 'WAKE_DETECTION_ACTIVE') {
    pill.textContent = 'MIC + WAKE LIVE';
    pill.dataset.state = 'warn';
  } else if (micOn) {
    pill.textContent = 'MIC LIVE';
    pill.dataset.state = 'ok';
  } else {
    pill.textContent = 'MIC OFF';
    pill.dataset.state = 'off';
  }
  wakeSel.value = view.wake.mode;
  listenBtn.disabled = !view.stt.available;
  listenBtn.title = view.stt.available
    ? 'Listen once through the runtime speech recogniser'
    : `Speech-to-text unavailable: ${view.stt.detail}`;

  kv(el<HTMLElement>('voice-kv'), [
    ['MIC STATE', view.micState, micOn ? 'ok' : ''],
    ['CAPTURE', view.capture.detail, view.capture.available ? 'ok' : 'warn'],
    ['DEVICE', view.capture.detected ?? 'none detected', view.capture.detected ? 'ok' : 'warn'],
    ['STT', view.stt.available ? 'available' : 'unavailable', view.stt.available ? 'ok' : 'warn'],
    ['TTS', view.tts.available ? (view.tts.speakerOn ? 'on' : 'available (muted)') : 'unavailable', view.tts.available ? 'ok' : 'warn'],
    ['WAKE', `${view.wake.mode}${view.wake.detectionActive ? ' · active' : ''}`],
  ]);
}

// ------------------------------------------------------------------ Local AI

function formatSize(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return 'unknown size';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

/**
 * The header pill reflects ONLY what a real probe returned. READY requires a
 * running server AND an installed model; anything else shows the honest state.
 */
function renderLocalAiPill(view: LocalAiView | null): void {
  if (!view) {
    pillAi.textContent = 'AI: …';
    pillAi.dataset.state = 'boot';
    return;
  }
  if (view.serverRunning && view.modelCount > 0) {
    // Model names stay out of the header (spec 22) — Settings → Local AI and
    // Developer Diagnostics show the actual model.
    pillAi.textContent = 'AI: READY';
    pillAi.dataset.state = 'ok';
  } else if (view.serverRunning) {
    pillAi.textContent = 'AI: NO MODEL';
    pillAi.dataset.state = 'warn';
  } else if (view.installed) {
    pillAi.textContent = 'AI: OFFLINE';
    pillAi.dataset.state = 'warn';
  } else {
    pillAi.textContent = 'AI: NOT INSTALLED';
    pillAi.dataset.state = 'fail';
  }
  pillAi.title = view.problems.length ? view.problems.join('\n') : view.detail;
}

function renderLocalAi(view: LocalAiView): void {
  localAiView = view;
  renderLocalAiPill(view);
  const rows: Array<[string, string, string?]> = [
    ['RUNTIME', view.installed ? `Ollama${view.binaryVersion ? ` v${view.binaryVersion}` : ''}` : 'NOT INSTALLED', view.installed ? 'ok' : 'warn'],
    ['SERVER', view.serverRunning ? `running (${view.owner === 'app' ? 'BY AI-managed' : 'your Ollama'})` : 'not running', view.serverRunning ? 'ok' : ''],
    ['MODELS', String(view.modelCount)],
    ['DEFAULT', view.defaultModel ?? '(not selected)', view.defaultModel ? 'ok' : ''],
    ['ACTIVE', view.selectedModel ?? 'none usable', view.selectedModel ? 'ok' : 'warn'],
  ];
  // Phase 74: the orchestrator's plan for a representative request + why.
  const orc = view.orchestration;
  if (orc) {
    const plan = orc.steps.length
      ? orc.steps.map((s) => `${s.model}(${s.role})`).join(' → ')
      : `no model (${orc.reason})`;
    rows.push(['ORCHESTRATOR', orc.chosen ? `use ${orc.chosen} (${orc.reason})` : `no model (${orc.reason})`, orc.chosen ? 'ok' : 'warn']);
    rows.push(['PLAN', plan, orc.steps.length ? 'ok' : 'warn']);
    if (orc.hardware) {
      rows.push([
        'HARDWARE',
        `${orc.hardware.os}, ${orc.hardware.ramGB} GB RAM${orc.hardware.gpu ? `, ${orc.hardware.gpu}` : ''}`,
      ]);
    }
    kv(el<HTMLElement>('localai-kv'), rows);
    const prow = document.getElementById('localai-orchestration');
    if (prow) {
      const roster = orc.roster
        .map((m) => `${m.model}: ${m.ready ? 'READY' : 'NOT READY'} (${m.role}${m.estGB ? `, ~${m.estGB} GB` : ''}${m.vision ? ', vision' : ''}${m.embeddings ? ', embeddings' : ''})`)
        .join(' | ');
      const hw = orc.hardware
        ? `ram=${orc.hardware.ramUsedRatio * 100}% used${orc.hardware.gpu ? `, gpu=${orc.hardware.gpu}` : ''}`
        : 'hardware probe unavailable';
      prow.textContent = `Task ${orc.taskType} (${orc.complexity}, ${orc.needs.length ? orc.needs.join('+') : 'general'}), ${orc.deEscalated ? 'de-escalated' : 'standard'}: ${plan} · Why: ${orc.provenance.map((p) => `${p.step}=${p.detail}`).join(' · ')} · ${hw}`;
      prow.title =
        `Representative request: ${orc.requestText} (${orc.category})\nRoster: ${roster}\nHardware: ${hw}`;
      prow.hidden = false;
    }
  } else {
    kv(el<HTMLElement>('localai-kv'), rows);
  }

  const list = el<HTMLUListElement>('localai-models');
  list.replaceChildren();
  if (view.models.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = 'No models installed yet.';
    list.appendChild(empty);
  }
  for (const m of view.models) {
    const li = document.createElement('li');
    const tags: string[] = [];
    if (m.vision) tags.push('vision');
    if (m.embeddings) tags.push('embeddings');
    li.appendChild(node('span', 'st', (view.selectedModel === m.name ? 'DEF' : 'OK ').slice(0, 3)));
    li.appendChild(node('span', 'goal', `${m.name} · ${formatSize(m.sizeBytes)}${tags.length ? ` · ${tags.join(',')}` : ''}`));
    if (view.defaultModel !== m.name) {
      const use = document.createElement('button');
      use.className = 'chat-del';
      use.type = 'button';
      use.textContent = '→';
      use.title = `Make ${m.name} the default model`;
      use.addEventListener('click', () => void selectModel(m.name));
      li.appendChild(use);
    }
    const del = document.createElement('button');
    del.className = 'chat-del';
    del.type = 'button';
    del.textContent = '×';
    del.title = `Remove ${m.name} (${formatSize(m.sizeBytes)} freed) — asks for confirmation`;
    del.addEventListener('click', () => void removeModel(m, formatSize(m.sizeBytes ?? 0)));
    li.appendChild(del);
    list.appendChild(li);
  }

  const hint = el<HTMLDivElement>('localai-setup-hint');
  if (!view.installed) {
    hint.hidden = false;
    hint.textContent = 'Ollama is not installed. Click INSTALL below to set up local AI (about 1.5 GB, one time).';
  } else if (!view.serverRunning) {
    hint.hidden = false;
    hint.textContent = 'Ollama is installed but not running. Click START.';
  } else if (view.modelCount === 0) {
    hint.hidden = false;
    hint.textContent = 'Download a model below to enable local AI. Qwen2.5 0.5B is the smallest first model.';
  } else {
    hint.hidden = true;
    hint.textContent = '';
  }

  // Start/Stop reflect what can actually be done right now.
  el<HTMLButtonElement>('btn-localai-start').disabled = !view.installed || view.serverRunning || view.busy === true;
  el<HTMLButtonElement>('btn-localai-stop').disabled = !view.managedByApp || view.busy === true;
}

async function refreshLocalAi(): Promise<void> {
  try {
    const [view, catalog] = await Promise.all([byai.localAi.status(), byai.localAi.catalog()]);
    localAiCatalogRows = catalog;
    const select = el<HTMLSelectElement>('localai-catalog');
    select.replaceChildren();
    for (const c of catalog) {
      const opt = document.createElement('option');
      opt.value = c.name;
      opt.textContent = `${c.label} · ${formatSize(c.approxBytes)}${c.vision ? ' · vision' : ''}${c.embeddings ? ' · embeddings' : ''}`;
      select.appendChild(opt);
    }
    renderLocalAi(view);
  } catch (err) {
    diag('ERROR', 'LOCAL AI', errText(err));
  }
}

async function selectModel(name: string): Promise<void> {
  try {
    const result = await byai.localAi.select({ model: name });
    print(result.installed ? 'ok' : 'warn', 'LOCAL AI', result.detail);
    await refreshLocalAi();
  } catch (err) {
    print('error', 'LOCAL AI', errText(err));
  }
}

async function removeModel(m: { name: string; sizeBytes?: number }, sizeLabel: string): Promise<void> {
  const confirmed = confirm(`Remove ${m.name}?\n\nDisk space recovered: about ${sizeLabel}.\nThis cannot be undone.`);
  if (!confirmed) return;
  try {
    await byai.localAi.remove({ model: m.name });
    print('ok', 'BY AI', `${m.name} removed.`);
    await refreshLocalAi();
  } catch (err) {
    print('error', 'LOCAL AI', errText(err));
  }
}

function showProgress(text: string, percent?: number): void {
  const track = el<HTMLDivElement>('localai-progress-track');
  const bar = el<HTMLDivElement>('localai-progress-bar');
  const label = el<HTMLDivElement>('localai-progress-text');
  track.hidden = false;
  label.textContent = text;
  bar.style.width = percent !== undefined ? `${Math.min(100, Math.max(0, percent)).toFixed(0)}%` : '40%';
}

function hideProgress(): void {
  el<HTMLDivElement>('localai-progress-track').hidden = true;
  el<HTMLDivElement>('localai-progress-text').textContent = '';
}

el('btn-localai-start').addEventListener('click', () => {
  showStatus('CONNECTING');
  void byai.localAi.start().then(() => { clearStatus(); void refreshLocalAi(); }).catch((err) => { clearStatus(); diag('ERROR', 'LOCAL AI', errText(err)); });
});
el('btn-localai-stop').addEventListener('click', () => {
  void byai.localAi.stop().then((v) => { renderLocalAi(v); print('ok', 'BY AI', 'Local AI stopped. Your own Ollama is never touched.'); }).catch((err) => diag('ERROR', 'LOCAL AI', errText(err)));
});
el('btn-localai-refresh').addEventListener('click', () => void refreshLocalAi());
el('btn-localai-test').addEventListener('click', () => {
  showStatus('RUNNING');
  void byai.localAi
    .test()
    .then((r) => {
      clearStatus();
      diag('INFO', 'LOCAL AI TEST', `${r.detail}\nModel: ${r.model ?? '(none)'}\nResponse: ${r.response || '(empty)'}`);
      print(r.ok ? 'ok' : 'error', 'BY AI', r.ok ? 'The local AI answered correctly.' : 'The local AI test failed. See Developer Diagnostics.');
      if (r.ok && speaking) void byai.voice.speak({ text: 'BY AI local model ready' });
    })
    .catch((err) => {
      clearStatus();
      print('error', 'BY AI', 'The local AI test failed. See Developer Diagnostics.');
      diag('ERROR', 'LOCAL AI', errText(err));
    });
});
el('btn-localai-pull').addEventListener('click', () => {
  const select = el<HTMLSelectElement>('localai-catalog');
  const name = select.value;
  const entry = localAiCatalogRows.find((c) => c.name === name);
  const diskNote = entry ? `Approximate download size: ${formatSize(entry.approxBytes)}.` : '';
  if (!confirm(`Download ${name}?\n${diskNote}\nYou can cancel only by closing BY AI while Ollama pulls; partial downloads resume.`)) return;
  showProgress(`Downloading ${name}…`);
  void byai.localAi
    .pull({ model: name })
    .then((r) => {
      hideProgress();
      if (r.ok && r.appeared) {
        print('ok', 'LOCAL AI', `${name} downloaded and ready.`);
        if (!localAiView?.defaultModel) void selectModel(name);
      } else {
        print('error', 'LOCAL AI', r.error ?? `${name} did not appear in the model list. Re-check with REFRESH.`);
      }
      return refreshLocalAi();
    })
    .catch((err) => {
      hideProgress();
      print('error', 'LOCAL AI', errText(err));
    });
});

// ------------------------------------------------------------------ voice loop

/**
 * One wake → acknowledge → listen → ask → speak cycle. Triggered by the
 * global hotkey (Ctrl+Shift+B) or the tray. The acknowledgement is spoken
 * IMMEDIATELY and locally (Part 42: it must not depend on the AI model).
 * Every step reports honestly: if STT is not available, the user is told
 * instead of being ignored.
 */
let voiceTurnRunning = false;
async function runVoiceTurn(trigger: string): Promise<void> {
  if (voiceTurnRunning) return; // one session at a time (Part 33)
  voiceTurnRunning = true;
  // Clean voice UX (spec 34/35): statuses only, no wake-detection logs.
  diag('INFO', 'VOICE', `wake triggered via ${trigger}`);
  showStatus('LISTENING');
  try {
    // Wake response: local TTS, no AI involvement.
    const ack = await byai.voice.speak({ text: "Yes, I'm listening." });
    if (!ack.ok) diag('WARN', 'VOICE', `acknowledgement could not be spoken: ${ack.detail}`);
    const heard = await byai.transcribe({ timeoutMs: 8000 });
    clearStatus();
    if (!heard.transcript) {
      print('warn', 'BY AI', "Sorry, I couldn't hear anything.");
      diag('WARN', 'VOICE', heard.detail || 'empty transcript');
      return;
    }
    // The user line is printed inside send() so it appears exactly once.
    if (busy) {
      print('warn', 'BY AI', 'I am still working — your words are in the message box for the next turn.');
      input.value = heard.transcript;
      return;
    }
    input.value = heard.transcript;
    await send();
    // The answer was already spoken inside send() when the speaker is on.
    if (!speaking) diag('INFO', 'VOICE', 'speaker is off; answer shown as text');
  } catch (err) {
    clearStatus();
    print('error', 'BY AI', 'Voice did not work just now.');
    diag('ERROR', 'VOICE', errText(err));
  } finally {
    voiceTurnRunning = false;
  }
}

function renderTasks(tasks: TaskView[]): void {
  const list = el<HTMLUListElement>('task-list');
  list.textContent = '';
  for (const t of tasks.slice(0, 8)) {
    const li = document.createElement('li');
    li.appendChild(node('span', 'st', t.status.slice(0, 4).padEnd(4)));
    li.appendChild(node('span', 'goal', t.goal));
    list.appendChild(li);
  }
  if (!busy) {
    taskNow.textContent = 'Ready.';
  }
  // Task details stay internal (spec 47/49).
  diag('DEBUG', 'TASKS', tasks.slice(0, 8).map((t) => `${t.status} ${t.goal}`).join('\n') || 'none');
}

function renderApprovals(records: typeof lastApprovals): void {
  lastApprovals = records;
  const host = el('approval-list');
  host.textContent = '';
  if (!records.length) {
    host.appendChild(node('p', 'empty', 'No pending approvals.'));
    return;
  }
  for (const r of records) {
    const card = node('div', 'approval');
    card.appendChild(node('div', 'title', `${r.tool} · risk ${r.risk}`));
    card.appendChild(node('div', 'reason', `queued ${new Date(r.createdAt).toLocaleTimeString()}`));
    card.appendChild(node('div', 'reason', r.input));
    const actions = node('div', 'actions');
    const yes = node('button', 'btn btn-ghost', 'APPROVE') as HTMLButtonElement;
    const no = node('button', 'btn btn-ghost', 'REJECT') as HTMLButtonElement;
    yes.addEventListener('click', () => void decideStored(r.id, 'approve', yes, no));
    no.addEventListener('click', () => void decideStored(r.id, 'reject', yes, no));
    actions.append(yes, no);
    card.appendChild(actions);
    host.appendChild(card);
  }
}

async function decideStored(
  id: string,
  decision: 'approve' | 'reject',
  yes: HTMLButtonElement,
  no: HTMLButtonElement
): Promise<void> {
  yes.disabled = true;
  no.disabled = true;
  const result = await byai.approvals.decide({ id, decision });
  diag('INFO', 'APPROVAL', `${id.slice(0, 12)} → ${result.status}${result.error ?? ''}`);
  print(result.ok ? 'ok' : 'warn', 'BY AI', decision === 'approve' ? 'Approved.' : 'Rejected.');
  renderApprovals(await byai.approvals.list());
}

/** Renders a live, blocking approval prompt for the running agent. */
function renderPrompt(prompt: ApprovalPrompt): void {
  pendingApproval = prompt;
  const host = el('approval-list');
  const card = node('div', 'approval waiting');
  card.id = 'live-approval';
  card.appendChild(node('div', 'title', `APPROVAL REQUIRED · ${prompt.tool} · risk ${prompt.risk}`));
  card.appendChild(node('div', 'reason', prompt.reason));
  const pre = document.createElement('pre');
  try {
    pre.textContent = JSON.stringify(prompt.input, null, 2) ?? '(no input)';
  } catch {
    pre.textContent = '(unserialisable input)';
  }
  card.appendChild(pre);
  const actions = node('div', 'actions');
  const yes = node('button', 'btn btn-send', 'APPROVE') as HTMLButtonElement;
  const no = node('button', 'btn btn-stop', 'REJECT') as HTMLButtonElement;
  yes.addEventListener('click', () => void decideLive(prompt.token, 'approve'));
  no.addEventListener('click', () => void decideLive(prompt.token, 'reject'));
  actions.append(yes, no);
  card.appendChild(actions);
  host.prepend(card);
  // Approvals are safety-critical and stay in chat (spec 33), with a plain-
  // language action name; tool identifiers remain in diagnostics.
  print('warn', 'APPROVAL REQUIRED', `${prompt.reason || prompt.tool} — decide below.`);
  diag('INFO', 'APPROVAL', `${prompt.tool} (risk ${prompt.risk})`);
}

async function decideLive(token: string, decision: 'approve' | 'reject'): Promise<void> {
  const card = document.getElementById('live-approval');
  if (card) {
    card.querySelectorAll('button').forEach((b) => ((b as HTMLButtonElement).disabled = true));
  }
  try {
    await byai.agent.decide({ token, decision });
    print(decision === 'approve' ? 'ok' : 'warn', 'BY AI', decision === 'approve' ? 'Approved.' : 'Rejected.');
  } catch (err) {
    print('error', 'BY AI', 'The decision could not be recorded.');
    diag('ERROR', 'APPROVAL', errText(err));
  } finally {
    pendingApproval = null;
    document.getElementById('live-approval')?.remove();
  }
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function startLive(): void {
  liveText = '';
  liveBody = print('agent', 'BY AI', '');
  const caret = node('span', 'caret', '.');
  liveBody.appendChild(caret);
}

function pushLive(chunk: string): void {
  if (!liveBody) startLive();
  if (!liveBody) return;
  const caret = liveBody.querySelector('.caret');
  if (caret) caret.remove();
  liveText += chunk;
  liveBody.textContent = liveText;
  if (atBottom()) transcript.scrollTop = transcript.scrollHeight;
}

function endLive(finalText?: string): void {
  if (finalText !== undefined) liveText = finalText;
  if (liveBody) {
    liveBody.querySelector('.caret')?.remove();
    if (liveText.trim()) {
      applyMarkdown(liveBody, liveText);
      // Honest "Based on" line (spec 6): only sources ACTUALLY retrieved this
      // turn, only when the answer arrived. Never fabricated.
      if (lastKnowledgeSources.length && liveText.trim()) {
        const cite = node('div', 'kb-sources');
        cite.appendChild(node('span', 'kb-sources-label', 'Based on:'));
        const list = node('span', 'kb-sources-list', ` ${lastKnowledgeSources.join(' · ')}`);
        cite.appendChild(list);
        liveBody.appendChild(cite);
      }
    } else {
      liveBody.textContent = '';
    }
    if (atBottom()) transcript.scrollTop = transcript.scrollHeight;
  }
  lastKnowledgeSources = [];
  liveBody = null;
  liveText = '';
}

/** Knowledge sources retrieved for the answer currently being streamed. */
let lastKnowledgeSources: string[] = [];

// ------------------------------------------------------------------ events

function onEvent(event: DesktopEvent): void {
  switch (event.type) {
    case 'ready':
      renderIdentity(event.identity);
      return;

    case 'log':
      diag(event.level === 'error' ? 'ERROR' : event.level === 'warn' ? 'WARN' : 'INFO', 'RUNTIME', event.text);
      return;

    case 'localai.progress': {
      const p = event.progress;
      if (p.done) {
        hideProgress();
        // Download completion is user-relevant; percentages stay honest in the
        // panel progress bar, raw statuses go to diagnostics.
        if (p.error) {
          print('error', 'BY AI', 'The download failed. See Developer Diagnostics.');
          diag('ERROR', 'LOCAL AI', `${p.status}: ${p.error}`);
        } else {
          print('ok', 'BY AI', p.kind === 'pull' && p.model ? `${p.model} downloaded and ready.` : 'Download complete.');
        }
        void refreshLocalAi();
        return;
      }
      const target = p.kind === 'pull' && p.model ? p.model : 'Runtime download';
      showProgress(
        `${target}: ${p.status}${p.percent !== undefined ? ` — ${p.percent.toFixed(0)}%` : ''}${p.totalBytes ? ` (${formatSize(p.receivedBytes)} of ${formatSize(p.totalBytes)})` : ''}`,
        p.percent
      );
      return;
    }

    case 'voice.wake':
      void runVoiceTurn(event.detail);
      return;

    case 'agent.started':
      // The user's own message is printed in send() BEFORE this event arrives;
      // starting the live response bubble here keeps the order USER → AI.
      startLive();
      showStatus('THINKING');
      diag('DEBUG', 'AGENT', `run started (mode ${event.mode})`);
      return;

    case 'agent.thinking':
      showStatus('THINKING');
      if (event.step) diag('DEBUG', 'THINKING', event.step);
      return;

    case 'agent.plan':
      // Internal plan: hidden by default (spec 13/49).
      diag('DEBUG', 'PLAN', event.steps.map((s, i) => `${i + 1}. ${s.description}${s.tool ? ` [${s.tool}]` : ''}`).join('\n'));
      return;

    case 'agent.context':
      // Knowledge/memory retrieval is silent in chat (spec 14/16), but real
      // knowledge citations are remembered for the answer's "Based on" line.
      lastKnowledgeSources = event.knowledgeSources ?? [];
      diag('DEBUG', 'CONTEXT', `${event.sources} source(s) via ${event.engines.join(', ') || 'none'}${event.warnings.length ? `\n${event.warnings.join('\n')}` : ''}`);
      return;

    case 'agent.local_fallback':
      diag('WARN', 'FALLBACK', event.reason);
      return;

    case 'tool.selected':
      diag('DEBUG', 'TOOL', `selected ${event.tool}`);
      return;

    case 'tool.started':
      showStatus(statusForTool(event.tool));
      diag('DEBUG', 'TOOL', `running ${event.tool}…`);
      return;

    case 'tool.progress':
      diag('DEBUG', 'TOOL', `${event.tool}: ${event.message}`);
      return;

    case 'tool.completed':
      diag('INFO', 'TOOL', `${event.tool} done${event.summary ? `\n${event.summary}` : ''}`);
      return;

    case 'tool.failed':
      diag('ERROR', 'TOOL', `${event.tool} failed: ${event.error}`);
      return;

    case 'change_set': {
      diag('INFO', 'CHANGE SET', `${event.created ? 'created' : 'updated'} ${event.path}\n${event.diff}`);
      return;
    }

    case 'message.delta':
      pushLive(event.content);
      return;

    case 'approval.request':
      renderPrompt(event.prompt);
      return;

    case 'approval.resolved':
      if (event.decision !== 'APPROVED') {
        print('warn', 'APPROVAL', `${event.tool} ${event.decision.toLowerCase()} — the action was not performed.`);
      }
      diag('INFO', 'APPROVAL', `${event.tool}: ${event.decision}`);
      return;

    case 'agent.completed':
      clearStatus();
      endLive(event.response);
      // Task IDs / iteration counts stay internal (spec 47).
      diag('INFO', 'TASK', `${event.taskId} → ${event.status} in ${event.iterations} iteration(s)`);
      // Only completed answers belong in the history; a cancelled or failed run
      // must not leave a half-answer that looks like a real reply.
      if (event.status === 'COMPLETED' && event.response.trim()) {
        void persistMessage('assistant', event.response, event.taskId);
      }
      return;

    case 'agent.failed':
      clearStatus();
      endLive();
      // User-friendly failure, no raw stack (spec 45).
      print('error', 'BY AI', "I couldn't finish that. The technical detail is in Developer Diagnostics.");
      diag('ERROR', 'TASK', event.error);
      return;

    case 'agent.cancelled':
      clearStatus();
      endLive();
      print('warn', 'BY AI', 'Stopped.');
      return;

    case 'approvals.changed':
      renderApprovals(event.approvals);
      return;

    case 'projects.changed':
      if (identity) renderProject(identity, event.projects);
      return;

    case 'security.changed':
      renderSecurity(event.security);
      return;

    case 'companion.changed':
      renderCompanion(event.companion);
      renderNotificationCenter(event.companion);
      return;

    case 'companion.notification':
      unreadNotifications++;
      notifBadge.textContent = `BELL ${unreadNotifications}`;
      diag('INFO', 'COMPANION', event.notification.title);
      return;

    case 'companion.pairing_request':
      onPairingRequest(event.request);
      return;

    case 'companion.phone_event':
      diag('INFO', 'COMPANION', event.text);
      return;

    case 'files.attached':
      diag('INFO', 'ATTACH', `${event.file.name}: ${Math.round(event.file.percent)}%${event.file.error ? ` — ${event.file.error}` : ''}`);
      return;

    case 'voice.changed':
      renderVoice(event.voice);
      return;

    case 'error':
      // Raw main-process errors are technical; the user gets a calm line and
      // the detail goes to diagnostics (spec 45).
      diag('ERROR', event.scope.toUpperCase(), event.message);
      if (devMode) print('error', event.scope, event.message);
      return;

    default:
      return;
  }
}

// ------------------------------------------------------------------ wiring

async function boot(): Promise<void> {
  if (!byai) {
    print('error', 'BRIDGE', 'The preload bridge did not load. Restart BY AI desktop.');
    return;
  }
  byai.onEvent(onEvent);

  try {
    const data = await byai.bootstrap();
    console.info(
      `[renderer] runtime handshake OK: ${data.identity.runtimeLabel} | engine=${data.aiEngine.label} | ` +
        `doctor=${data.doctor.length} checks | projects=${data.projects.length} | approvals=${data.approvals.length}`
    );
    renderIdentity(data.identity);
    renderProject(data.identity, data.projects);
    renderSecurity(data.security);
    renderVoice(data.voice);
    renderTasks(data.tasks);
    renderApprovals(data.approvals);
    void refreshLocalAi();
    void refreshCompanion();

    // Reopen the last conversation so a restart does not look like data loss.
    await refreshConversations();
    if (conversationCache.length > 0) {
      await openConversation(conversationCache[0].id);
    } else {
      chatCurrent.textContent = 'no history yet';
    }

    // ---- Clean startup (spec 2/21): no RUNTIME READY, BOOT, doctor counts,
    // versions or paths in the conversation. They live in diagnostics.
    diag('INFO', 'BOOT', `runtime: ${data.identity.runtimeLabel}`);
    diag('INFO', 'BOOT', `engine: ${data.aiEngine.label} — ${data.aiEngine.reason}`);
    diag('INFO', 'BOOT', `electron ${data.identity.electron} · node ${data.identity.node} · workspace ${data.identity.workspaceRoot}`);
    for (const line of data.bootLog) diag('INFO', 'BOOT', line);
    const diagFailed = data.doctor.filter((c) => c.status === 'FAIL');
    const diagWarned = data.doctor.filter((c) => c.status === 'WARN').length;
    diag('INFO', 'DOCTOR', `${data.doctor.length - diagWarned - diagFailed.length} ok, ${diagWarned} warn, ${diagFailed.length} fail`);
    for (const c of data.doctor) diag(c.status === 'FAIL' ? 'ERROR' : c.status === 'WARN' ? 'WARN' : 'DEBUG', 'DOCTOR', `${c.label}: ${c.detail}`);

    // The user sees a calm welcome placeholder — no technical lines, and not
    // a fake AI message (spec 25).
    showWelcome();
    if (diagFailed.length) {
      print('warn', 'BY AI', 'Some BY AI services need attention. Open Developer Diagnostics (DEV, top right) for details.');
    }
    if (byai.autoSend) {
      diag('INFO', 'DEMO', `auto-send: ${byai.autoSend}`);
      input.value = byai.autoSend;
      await send();
    }
  } catch (err) {
    print('error', 'BY AI', 'BY AI could not fully start. Open Developer Diagnostics for details.');
    diag('ERROR', 'BOOT FAILED', `${errText(err)}\n\nRun \`npm install\` and \`npm run build\` in the BY AI project, then try again.`);
  }
}

el('composer').addEventListener('submit', (event) => {
  event.preventDefault();
  void send();
});

// ---------------------------------------------------------------------------
// Conversations
//
// Chat history is persisted in the workspace, so a conversation survives closing
// the app. The renderer never stores the transcript itself - the runtime owns
// it, which keeps the CLI and the desktop reading the same history.
// ---------------------------------------------------------------------------

let activeConversationId = '';
let conversationCache: ConversationSummaryView[] = [];

function whenLabel(iso: string): string {
  const then = Date.parse(iso);
  if (Number.isFinite(then)) {
    const mins = Math.round((Date.now() - then) / 60000);
    if (mins < 1) return 'now';
    if (mins < 60) return `${mins}m`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours}h`;
    const days = Math.round(hours / 24);
    if (days < 7) return `${days}d`;
  }
  return '';
}

function renderConversationList(): void {
  chatList.replaceChildren();
  if (conversationCache.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.textContent = chatSearch.value.trim() ? 'No matching conversations.' : 'No saved conversations yet.';
    chatList.appendChild(empty);
    return;
  }
  for (const convo of conversationCache) {
    const li = document.createElement('li');
    li.dataset.active = String(convo.id === activeConversationId);
    li.title = `${convo.title}\n${convo.messageCount} message(s)`;

    const title = document.createElement('span');
    title.className = 'chat-title';
    title.textContent = convo.title;
    li.appendChild(title);

    const count = document.createElement('span');
    count.className = 'chat-count';
    const when = whenLabel(convo.updatedAt);
    count.textContent = when || String(convo.messageCount);
    li.appendChild(count);

    const del = document.createElement('button');
    del.className = 'chat-del';
    del.type = 'button';
    del.textContent = '×';
    del.title = `Delete "${convo.title}"`;
    del.addEventListener('click', (event) => {
      event.stopPropagation();
      void deleteConversation(convo);
    });
    li.appendChild(del);

    li.addEventListener('click', () => void openConversation(convo.id));
    chatList.appendChild(li);
  }
}

async function refreshConversations(): Promise<void> {
  try {
    const query = chatSearch.value.trim();
    conversationCache = query ? await byai.conversations.search(query) : await byai.conversations.list();
    renderConversationList();
  } catch (err) {
    diag('ERROR', 'CHAT', errText(err));
  }
}

/** Makes sure there is somewhere to store the next message. */
async function ensureConversation(): Promise<string> {
  if (activeConversationId) return activeConversationId;
  const created = await byai.conversations.create();
  activeConversationId = created.id;
  chatCurrent.textContent = created.title;
  await refreshConversations();
  return activeConversationId;
}

async function openConversation(id: string): Promise<void> {
  const convo: ConversationView | null = await byai.conversations.get(id);
  if (!convo) {
    print('warn', 'CHAT', 'That conversation no longer exists.');
    await refreshConversations();
    return;
  }
  activeConversationId = convo.id;
  chatCurrent.textContent = convo.title;
  console.info(`[renderer] conversation opened: ${convo.id} "${convo.title}" (${convo.messages.length} message(s))`);
  transcript.replaceChildren();
  for (const message of convo.messages) {
    const who = message.role === 'user' ? 'YOU' : message.role.toUpperCase();
    const body = message.attachments?.length
      ? `${message.content}\n\n[Attachments: ${message.attachments.map((a) => `${a.name || a.path} (${fmtBytes(a.sizeBytes)})`).join(', ')}]`
      : message.content;
    print(message.role === 'user' ? 'user' : 'agent', who, body);
  }
  if (convo.messages.length === 0) {
    showWelcome();
  } else {
    clearWelcome();
  }
  transcript.scrollTop = transcript.scrollHeight;
  renderConversationList();
}

async function newConversation(): Promise<void> {
  const created = await byai.conversations.create();
  activeConversationId = created.id;
  chatCurrent.textContent = created.title;
  transcript.replaceChildren();
  showWelcome();
  await refreshConversations();
  input.focus();
}

async function deleteConversation(convo: ConversationSummaryView): Promise<void> {
  const { ok } = await byai.conversations.remove(convo.id);
  if (!ok) {
    print('warn', 'CHAT', `"${convo.title}" was already gone.`);
  } else if (convo.id === activeConversationId) {
    activeConversationId = '';
    transcript.replaceChildren();
    chatCurrent.textContent = '—';
    print('system', 'CHAT', 'Conversation deleted.');
  }
  await refreshConversations();
}

/**
 * Saves one message. A storage failure is reported but never blocks the chat:
 * losing history is bad, refusing to answer because history failed is worse.
 */
async function persistMessage(
  role: 'user' | 'assistant' | 'system',
  content: string,
  taskId?: string | null,
  attachments?: ConversationAttachmentView[]
): Promise<void> {
  try {
    const id = await ensureConversation();
    await byai.conversations.append(id, { role, content, taskId: taskId ?? null, attachments: attachments ?? [] });
    await refreshConversations();
  } catch (err) {      print('warn', 'CHAT', 'This message could not be saved to history.');
      diag('WARN', 'CHAT', errText(err));
  }
}

newChatBtn.addEventListener('click', () => void newConversation());
chatSearch.addEventListener('input', () => void refreshConversations());

// ------------------------------------------- composer: grow, keys, drop, paste

const MAX_DROP_BYTES = 512 * 1024;
const TEXTUAL =
  /\.(txt|md|markdown|csv|tsv|json|ya?ml|log|ini|cfg|conf|toml|env|sh|bat|ps1|py|js|mjs|cjs|ts|tsx|jsx|css|scss|html?|xml|sql|go|rs|java|c|cc|cpp|h|hpp|cs|rb|php|swift|kt)$/i;

function autoGrow(): void {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 220)}px`;
}

input.addEventListener('input', autoGrow);
autoGrow();

input.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey) return;
  event.preventDefault();
  if (!busy) void send();
});

/** Picks files through the native dialog (main process stores them). */
function pickAndAttach(): void {
  attachBtn.disabled = true;
  void byai.files
    .pick()
    .then((result) => {
      if (result.saved.length > 0) {
        pendingAttachments.push(...result.saved.slice(0, 10 - pendingAttachments.length));
        renderAttachStrip();
      }
      if (result.rejected.length > 0) {
        const names = result.rejected.map((r) => r.name).filter(Boolean);
        composerHint.textContent = names.length
          ? `${names.join(', ')} was not attached (${(result.rejected.find((r) => r.name)?.reason ?? 'not allowed').toLowerCase()}).`
          : result.rejected[0]?.reason ?? 'Nothing was attached.';
        diag('WARN', 'ATTACH', result.rejected.map((r) => `${r.name}: ${r.reason}`).join('\n'));
      }
    })
    .catch((err) => {
      composerHint.textContent = 'The files could not be stored just now.';
      diag('ERROR', 'ATTACH', errText(err));
    })
    .finally(() => {
      attachBtn.disabled = false;
    });
}

function renderAttachStrip(): void {
  attachStrip.replaceChildren();
  attachStrip.hidden = pendingAttachments.length === 0;
  for (const attachment of pendingAttachments) {
    const chip = node('div', 'chip');
    chip.title = `${attachment.name} · ${attachment.kind} · ${attachment.sha256.slice(0, 12)}…`;
    chip.appendChild(node('span', 'chip-name', attachment.name));
    chip.appendChild(node('span', 'chip-meta', fmtBytes(attachment.sizeBytes)));
    const remove = node('span', 'chip-x', '×');
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      void removeAttachment(attachment.id);
    });
    chip.appendChild(remove);
    chip.addEventListener('click', () => void showAttachmentPreview(attachment.id));
    attachStrip.appendChild(chip);
  }
}

function removeAttachment(id: string): void {
  const view = pendingAttachments.find((a) => a.id === id);
  if (!view) return;
  void byai.files
    .remove(id)
    .then(() => {
      pendingAttachments = pendingAttachments.filter((a) => a.id !== id);
      renderAttachStrip();
      composerHint.textContent = `Removed ${view.name} from the message.`;
    })
    .catch((err) => diag('ERROR', 'ATTACH', errText(err)));
}

async function showAttachmentPreview(id: string): Promise<void> {
  const view = pendingAttachments.find((a) => a.id === id) ?? (await byai.files.list()).find((a) => a.id === id);
  if (!view) return;
  let preview: DesktopAttachmentPreview | null;
  try {
    preview = await byai.files.preview(id);
  } catch (err) {
    diag('ERROR', 'ATTACH', errText(err));
    return;
  }
  previewTitle.textContent = `${view.name} — ${fmtBytes(view.sizeBytes)}`;
  if (!preview) {
    previewBody.textContent = 'No preview is available for this file.';
  } else if (preview.reason) {
    previewBody.textContent = `Preview not available: ${preview.reason}`;
  } else {
    const lines: string[] = [];
    if (typeof preview.width === 'number' && typeof preview.height === 'number') {
      lines.push(`Image ${preview.width} × ${preview.height}px · ${view.mimeType}`);
    }
    if (preview.text !== undefined) {
      lines.push(preview.text.length > 0 ? preview.text : '(no extractable text)');
      if (preview.truncated) lines.push('… preview truncated');
    }
    previewBody.textContent = lines.join('\n');
  }
  previewOverlay.hidden = false;
}

previewClose.addEventListener('click', () => {
  previewOverlay.hidden = true;
});
previewOverlay.addEventListener('click', (event) => {
  if (event.target === previewOverlay) previewOverlay.hidden = true;
});

attachBtn.addEventListener('click', () => {
  if (busy) return;
  pickAndAttach();
});

function dropFiles(files: FileList | null): void {
  if (!files || files.length === 0) return;
  // Phase 73: dropped files become real attachments through the store. The
  // renderer asks the preload bridge for the real path (webUtils) and the main
  // process stores + validates the bytes.
  const dropped = Array.from(files).slice(0, 10);
  const paths = dropped.map((f) => {
    try {
      return byai.files.fromFile(f);
    } catch {
      return null;
    }
  });
  if (paths.some((p) => typeof p === 'string')) {
    const valid = dropped.filter((_, i) => typeof paths[i] === 'string');
    const rest = dropped.filter((_, i) => typeof paths[i] !== 'string');
    for (const f of rest) dropTextFallback(f);
    const pathList = valid.map((_, i) => paths[i] as string);
    attachBtn.disabled = true;
    void byai.files
      .attach(pathList)
      .then((result) => {
        attachBtn.disabled = false;
        if (result.saved.length > 0) {
          pendingAttachments.push(...result.saved.slice(0, 10 - pendingAttachments.length));
          renderAttachStrip();
        }
        if (result.rejected.length > 0) {
          composerHint.textContent = result.rejected[0]?.reason ?? 'Some files were not attached (unsupported or too large).';
          diag('WARN', 'ATTACH', result.rejected.map((r) => `${r.name}: ${r.reason}`).join('\n'));
        }
      })
      .catch((err) => {
        attachBtn.disabled = false;
        composerHint.textContent = 'The dropped files could not be stored just now.';
        diag('ERROR', 'ATTACH', errText(err));
      });
    return;
  }
  // No path was resolvable (unusual): keep the original text-into-composer
  // behaviour as a bounded fallback.
  for (const file of dropped) dropTextFallback(file);
}

function dropTextFallback(file: File): void {
  if (!TEXTUAL.test(file.name)) {
    composerHint.textContent = `${file.name} is not a supported attachment. BY AI stores validated file types — or drop a .txt, .md, .json or .csv to paste it into the composer.`;
    diag('WARN', 'DROP', `Unsupported dropped file: ${file.name}`);
    return;
  }
  if (file.size > MAX_DROP_BYTES) {
    composerHint.textContent = `${file.name} is larger than 512 KB. Paste or drop a smaller part.`;
    diag('WARN', 'DROP', `Too large: ${file.name} (${file.size} bytes)`);
    return;
  }
  void file
    .text()
    .then((text) => {
      const clean = text.replace(/\r\n/g, '\n');
      input.value = input.value ? `${input.value}\n${clean}` : clean;
      autoGrow();
      input.focus();
      composerHint.textContent = `Added ${file.name} — review it, then press Enter to send`;
      diag('INFO', 'DROP', `Inserted ${file.name} (${clean.length} chars) into the composer`);
    })
    .catch((err) => diag('ERROR', 'DROP', `${file.name}: ${errText(err)}`));
}

const dropTargets: HTMLElement[] = [el<HTMLFormElement>('composer'), transcript];
for (const target of dropTargets) {
  target.addEventListener('dragover', (event) => {
    event.preventDefault();
    document.body.classList.add('dropping');
  });
  target.addEventListener('dragleave', () => document.body.classList.remove('dropping'));
  target.addEventListener('drop', (event) => {
    event.preventDefault();
    document.body.classList.remove('dropping');
    dropFiles(event.dataTransfer?.files ?? null);
  });
}

async function send(): Promise<void> {
  const text = input.value.trim();
  if (!text || busy) return;
  const attachments = pendingAttachments;
  pendingAttachments = [];
  attachStrip.replaceChildren();
  attachStrip.hidden = true;
  input.value = '';
  autoGrow();
  clearWelcome();
  setBusy(true);
  const mode = modeSel.value as AgentMode;
  console.info(`[renderer] sending to agent: mode=${mode} chars=${text.length} attachments=${attachments.length} text=${JSON.stringify(text.slice(0, 120))}`);
  // ---- Message order (spec 24/26): the USER's message is printed first,
  // then the AI response arrives. The old code printed the live AI bubble
  // from 'agent.started' before the user line — that ordering bug is fixed by
  // printing here, before any AI-side event can render.
  const userBody = attachments.length
    ? `${text}\n\n[Attachments: ${attachments.map((a) => `${a.name} (${fmtBytes(a.sizeBytes)})`).join(', ')}]`
    : text;
  print('user', 'YOU', userBody);
  // Save the question before the agent runs, so a crash or a cancelled run
  // still leaves the user's own words in the history.
  void persistMessage('user', text, null, toConversationAttachments(attachments));
  try {
    const result = await byai.agent.send({ text, mode, attachments });
    console.info(
      `[renderer] agent send returned: ok=${result.ok} status=${result.status ?? '-'} ` +
        `task=${result.taskId ?? '-'} responseChars=${result.response?.length ?? 0} ` +
        (result.error ? `error=${result.error}` : '')
    );
    if (!result.ok && result.error) {
      // Friendly failure; raw error goes to diagnostics (spec 45).
      print('error', 'BY AI', `${result.error}\nOpen Developer Diagnostics (DEV, top right) for technical detail.`);
      diag('ERROR', 'AGENT', result.error);
    }
    if (result.status && result.status !== 'COMPLETED') {
      diag('WARN', 'TASK', `${result.taskId ?? '-'} → ${result.status}`);
    }
    if (speaking && result.response) {
      // Voice response (Part 38): the AI answer is spoken, but the text was
      // already shown — a TTS failure never loses the answer.
      const spoken = await byai.voice.speak({ text: result.response.slice(0, 900) });
      if (!spoken.ok) diag('WARN', 'VOICE', `TTS failed (answer is above as text): ${spoken.detail}`);
    }
  } catch (err) {
    print('error', 'AGENT', errText(err));
  } finally {
    endLive();
    setBusy(false);
    composerHint.textContent = 'Enter to send · approvals pause the agent until you decide';
    renderTasks(await byai.tasks.list());
    renderApprovals(await byai.approvals.list());
    input.focus();
  }
}

stopBtn.addEventListener('click', () => {
  void byai.agent.cancel().then((r) => {
    diag('WARN', 'STOP', r.detail);
    print('warn', 'BY AI', r.ok ? 'Stopping — I will halt at the next checkpoint.' : 'Nothing to stop.');
  });
});

micBtn.addEventListener('click', () => {
  const next = !micOn;
  micBtn.disabled = true;
  micBtn.dataset.busy = 'true';
  void byai.voice
    .setMic({ enabled: next })
    .then((r) => {
      diag(r.ok ? 'INFO' : 'WARN', 'MIC', r.detail);
      print(r.ok ? 'ok' : 'warn', 'BY AI', r.ok ? (next ? 'Microphone on.' : 'Microphone off.') : 'The microphone could not be enabled.');
      return byai.voice.status();
    })
    .catch((err) => {
      print('error', 'BY AI', 'The microphone could not be enabled.');
      diag('ERROR', 'MIC', errText(err));
    })
    .finally(() => {
      micBtn.disabled = false;
      micBtn.dataset.busy = 'false';
    });
});

listenBtn.addEventListener('click', () => {
  listenBtn.disabled = true;
  micBtn.dataset.busy = 'true';
  showStatus('LISTENING');
  void byai.voice
    .listen({ timeoutMs: 8000 })
    .then((r) => {
      clearStatus();
      if (r.transcript) {
        print('user', 'YOU', r.transcript);
        if (!busy) input.value = r.transcript;
        else print('warn', 'BY AI', 'I am still working — your words are in the message box for the next turn.');
      } else {
        print('warn', 'BY AI', "I couldn't hear anything.");
        diag('WARN', 'VOICE', r.detail);
      }
    })
    .catch((err) => {
      clearStatus();
      print('error', 'BY AI', 'Voice did not work just now.');
      diag('ERROR', 'VOICE', errText(err));
    })
    .finally(() => {
      micBtn.dataset.busy = 'false';
      renderVoiceLast();
    });
});

async function renderVoiceLast(): Promise<void> {
  try {
    renderVoice(await byai.voice.status());
  } catch {
    /* status is best effort */
  }
}

wakeSel.addEventListener('change', () => {
  void byai.voice
    .setWakeMode({ mode: wakeSel.value as WakeMode })
    .then((r) => {
      diag(r.error ? 'ERROR' : 'INFO', 'WAKE', r.error ?? `${r.mode} — ${r.detail}`);
      print(r.error ? 'warn' : 'ok', 'BY AI', r.error ? 'Wake detection is unavailable.' : `Wake ${r.mode === 'OFF' ? 'off' : 'on'}.`);
    })
    .catch((err) => {
      print('warn', 'BY AI', 'Wake detection is unavailable.');
      diag('ERROR', 'WAKE', errText(err));
    });
});

el('btn-scan').addEventListener('click', () => {
  el('btn-scan').setAttribute('disabled', 'true');
  showStatus('CHECKING');
  void byai.security
    .scan()
    .then((view) => {
      clearStatus();
      print('ok', 'SECURITY', `Security scan complete. Firewall: ${view.firewall === 'OK' ? 'enabled' : view.firewall.toLowerCase()}. Alerts: ${view.alerts.length}.`);
    })
    .catch((err) => {
      clearStatus();
      print('error', 'BY AI', 'The security scan could not run just now.');
      diag('ERROR', 'SECURITY', errText(err));
    })
    .finally(() => el('btn-scan').removeAttribute('disabled'));
});

el('btn-doctor').addEventListener('click', () => {
  el('btn-doctor').setAttribute('disabled', 'true');
  void byai.runtime
    .doctor()
    .then((checks) => {
      // Doctor detail belongs in diagnostics (spec 44); the chat shows a
      // one-line, user-relevant summary only when something needs attention.
      for (const c of checks) diag(c.status === 'FAIL' ? 'ERROR' : c.status === 'WARN' ? 'WARN' : 'DEBUG', 'DOCTOR', `${c.label}: ${c.detail}`);
      const failed = checks.filter((c) => c.status === 'FAIL');
      print(failed.length ? 'warn' : 'ok', 'BY AI', failed.length
        ? `Some BY AI services need attention (${failed.length}). Open Developer Diagnostics for details.`
        : 'All checks passed.');
    })
    .catch((err) => {
      print('error', 'BY AI', 'Diagnostics could not run just now.');
      diag('ERROR', 'DOCTOR', errText(err));
    })
    .finally(() => el('btn-doctor').removeAttribute('disabled'));
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && pendingApproval) {
    void decideLive(pendingApproval.token, 'reject');
  }
  if (event.key === 'Enter' && document.activeElement !== input && !busy) {
    input.focus();
  }
});

// ---------------------------------------------------------------------------
// Phase 11: mobile companion panel + notification center.
// ---------------------------------------------------------------------------

const companionKv = el<HTMLElement>('companion-kv');
const companionDevices = el<HTMLUListElement>('companion-devices');
const companionQr = el<HTMLDivElement>('companion-qr');
const companionPairInfo = el<HTMLDivElement>('companion-pair-info');
const notifCenter = el<HTMLDivElement>('notif-center');
const notifCenterList = el<HTMLDivElement>('notif-center-list');
const notifBadge = el<HTMLButtonElement>('pill-notifications');
let unreadNotifications = 0;

function renderCompanion(view: import('../shared/contract').CompanionView): void {
  kv(companionKv, [
    ['CONNECTION', view.connection, view.connection === 'CONNECTED' ? 'ok' : view.connection === 'NOT_CONFIGURED' ? 'dim' : 'warn'],
    ['RELAY', view.relayUrl ?? 'NOT CONFIGURED', 'dim'],
    ['PHONES', String(view.devices.length), view.devices.length ? 'ok' : 'dim'],
    ...(view.lastError ? ([['LAST ERROR', view.lastError, 'warn']] as Array<[string, string, string?]>) : []),
  ]);
  companionDevices.textContent = '';
  // Notification categories (spec 11): real toggles, real persistence.
  const notifTypes = Object.entries(view.notificationPolicy ?? {});
  for (const [type, enabled] of notifTypes) {
    const li = node('li', undefined);
    li.appendChild(node('span', undefined, `Notify: ${type}`));
    const toggle = node('button', 'chat-del', enabled ? 'ON' : 'OFF');
    toggle.title = `Toggle ${type} notifications`;
    toggle.addEventListener('click', () => {
      void byai.companion.setNotificationPref({ type, enabled: !enabled }).then(refreshCompanion);
    });
    li.appendChild(node('span', 'muted', ''));
    li.appendChild(toggle);
    companionDevices.appendChild(li);
  }
  for (const device of view.devices) {
    const li = node('li', undefined);
    li.appendChild(node('span', undefined, `${device.name} (${device.platform})`));
    const perms = Object.entries(device.permissions).filter(([, v]) => v).length;
    const revoke = node('button', 'chat-del', 'REVOKE');
    revoke.title = 'Revoke this phone immediately';
    revoke.addEventListener('click', () => {
      if (!window.confirm(`Revoke ${device.name}? The phone loses access immediately.`)) return;
      void byai.companion.revoke({ deviceId: device.deviceId }).then(refreshCompanion);
    });
    li.appendChild(node('span', 'muted', `${perms} perms`));
    li.appendChild(revoke);
    companionDevices.appendChild(li);
  }
  if (!view.devices.length) {
    companionDevices.appendChild(node('li', 'muted', 'No phones paired yet.'));
  }
}

async function refreshCompanion(): Promise<void> {
  try {
    renderCompanion(await byai.companion.status());
  } catch {
    /* the panel keeps its last honest state */
  }
}

el('btn-companion-pair').addEventListener('click', () => {
  const btn = el('btn-companion-pair');
  btn.setAttribute('disabled', 'true');
  companionQr.hidden = false;
  companionQr.textContent = 'Generating single-use code…';
  companionPairInfo.hidden = true;
  byai.companion
    .createPairing()
    .then((pairing) => {
      companionQr.innerHTML = pairing.qrSvg;
      companionPairInfo.hidden = false;
      companionPairInfo.textContent = `Code ${pairing.code} — expires ${new Date(pairing.expiresAt).toLocaleTimeString()} (single use). In the phone app: Add Device → enter code. Approve the NEW DEVICE REQUEST here to finish pairing.`;
    })
    .catch((err) => {
      companionQr.hidden = false;
      companionQr.textContent = `Pairing failed: ${errText(err)}`;
    })
    .finally(() => btn.removeAttribute('disabled'));
});

el('btn-companion-connect').addEventListener('click', () => {
  void byai.companion
    .connect()
    .then((r) => diag('INFO', 'COMPANION', r.detail))
    .catch((err) => diag('ERROR', 'COMPANION', errText(err)))
    .finally(refreshCompanion);
});

el('btn-companion-refresh').addEventListener('click', () => void refreshCompanion());

// NEW DEVICE REQUEST (spec section 3): a phone that consumed a pairing code
// appears here; pairing completes ONLY when the desktop user approves.
let pairingRequestCard: HTMLDivElement | null = null;
function showPairingRequest(request: import('../shared/contract').CompanionPairingRequestView): void {
  pairingRequestCard?.remove();
  const card = node('div', 'pairing-request');
  card.appendChild(node('div', 'pairing-request-title', 'NEW DEVICE REQUEST'));
  card.appendChild(node('div', 'pairing-request-body', `${request.name} (${request.platform}) wants to connect to this PC.`));
  const actions = node('div', 'pairing-request-actions');
  const reject = node('button', 'btn btn-ghost', 'REJECT');
  const approve = node('button', 'btn btn-gold', 'APPROVE');
  const cleanup = (): void => {
    card.remove();
    pairingRequestCard = null;
  };
  reject.addEventListener('click', () => {
    void byai.companion.decidePairing({ claimId: request.claimId, decision: 'REJECT' }).then(cleanup);
  });
  approve.addEventListener('click', () => {
    void byai.companion.decidePairing({ claimId: request.claimId, decision: 'APPROVE' }).then(cleanup);
  });
  actions.appendChild(reject);
  actions.appendChild(approve);
  card.appendChild(actions);
  companionQr.parentNode?.insertBefore(card, companionQr);
  companionQr.hidden = false;
  companionQr.textContent = `Waiting for your decision… request expires ${new Date(request.expiresAt).toLocaleTimeString()}`;
  diag('INFO', 'COMPANION', `Pairing request from ${request.name} (${request.platform}).`);
}

function onPairingRequest(request: import('../shared/contract').CompanionPairingRequestView): void {
  showPairingRequest(request);
}

// Notification center: only real notifications, real unread counts.
function renderNotificationCenter(view: import('../shared/contract').CompanionView): void {
  notifCenterList.textContent = '';
  if (!view.notifications.length) {
    notifCenterList.appendChild(node('p', 'muted', 'No notifications.'));
  }
  for (const n of view.notifications) {
    const item = node('div', 'notif-item');
    item.appendChild(node('span', `notif-sev sev-${n.severity.toLowerCase()}`, n.severity));
    item.appendChild(node('div', 'notif-body', `${n.title}${n.groupCount && n.groupCount > 1 ? ` (×${n.groupCount})` : ''}\n${n.body}`));
    item.appendChild(node('span', 'muted', new Date(n.createdAt).toLocaleTimeString()));
    notifCenterList.appendChild(item);
  }
  unreadNotifications = view.notifications.length;
  notifBadge.textContent = `BELL ${unreadNotifications}`;
}

notifBadge.addEventListener('click', () => {
  notifCenter.hidden = !notifCenter.hidden;
  if (!notifCenter.hidden) {
    void refreshCompanion();
  }
});

el('btn-notif-clear').addEventListener('click', () => {
  void byai.companion.status().then((view) =>
    byai.companion
      .markRead({ ids: view.notifications.map((n) => n.id) })
      .then(refreshCompanion)
  );
});

// ---------------------------------------------------------------------------
// Developer Diagnostics drawer (spec 42/43): all technical information lives
// here — boot logs, doctor output, tool calls, task IDs, versions, errors.
// ---------------------------------------------------------------------------

const diagCenter = el<HTMLDivElement>('diag-center');
const diagList = el<HTMLDivElement>('diag-list');
const diagSearch = el<HTMLInputElement>('diag-search');
const diagDevMode = el<HTMLInputElement>('diag-devmode');
const pillDev = el<HTMLButtonElement>('pill-dev');

diagDevMode.checked = devMode;

diagDevMode.addEventListener('change', () => {
  devMode = diagDevMode.checked;
  localStorage.setItem('byai.devMode', devMode ? '1' : '0');
  print('system', 'BY AI', devMode
    ? 'Developer Mode is ON — internal events will also appear in the conversation.'
    : 'Developer Mode is OFF — the conversation stays clean.');
});

pillDev.addEventListener('click', () => {
  diagCenter.hidden = !diagCenter.hidden;
  if (!diagCenter.hidden) renderDiagList();
});

diagSearch.addEventListener('input', () => renderDiagList());

function renderDiagList(): void {
  const query = diagSearch.value.trim().toLowerCase();
  diagList.replaceChildren();
  const rows = diagEntries
    .filter((e) => !query || `${e.level} ${e.who} ${e.text}`.toLowerCase().includes(query))
    .slice(-300)
    .reverse();
  if (!rows.length) {
    diagList.appendChild(node('p', 'muted', 'No diagnostic entries.'));
    return;
  }
  for (const entry of rows) {
    const item = node('div', 'diag-item');
    item.appendChild(node('span', `diag-level level-${entry.level.toLowerCase()}`, entry.level));
    item.appendChild(node('div', 'notif-body', `${entry.who}\n${entry.text}`));
    item.appendChild(node('span', 'muted', new Date(entry.at).toLocaleTimeString()));
    diagList.appendChild(item);
  }
}

el('btn-diag-clear').addEventListener('click', () => {
  diagEntries = [];
  renderDiagList();
});

el('btn-diag-export').addEventListener('click', () => {
  // COPY DIAGNOSTIC REPORT is sanitized: secrets (tokens, API keys, bearer
  // headers, private keys) are redacted BEFORE anything leaves the app.
  const text = sanitizeDiagnosticText(diagEntries.map((e) => `${e.at} [${e.level}] ${e.who}: ${e.text}`).join('\n'));
  const blob = new Blob([text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `byai-diagnostics-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.log`;
  a.click();
  URL.revokeObjectURL(url);
});

/** Client-side redaction for anything that leaves the diagnostics drawer. */
const DIAG_SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/sk-[a-zA-Z0-9_-]{20,}/g, '[REDACTED]'],
  [/pk-[a-zA-Z0-9_-]{20,}/g, '[REDACTED]'],
  [/Bearer\s+[a-zA-Z0-9._~+/=-]{12,}/gi, 'Bearer [REDACTED]'],
  [/(?:api[_-]?key|apikey|secret|token|passwd|password|passphrase)["'=\s:]+["']?[a-zA-Z0-9._~+/=\-]{6,}["']?/gi, '[REDACTED]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]'],
];
function sanitizeDiagnosticText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of DIAG_SECRET_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

// ---------------------------------------------------------------------------
// Friendly errors with [VIEW DETAILS] (spec 4): the transcript never shows a
// stack trace. The details block carries only safe fields.
// ---------------------------------------------------------------------------
let diagnosticCounter = 0;
function showFriendlyError(friendly: string, details?: { code: string; subsystem: string; technical?: Record<string, string> }): void {
  const wrap = node('div', 'msg error');
  wrap.appendChild(node('span', 'who', 'BY AI'));
  const body = node('div', 'body');
  body.appendChild(node('span', undefined, friendly));
  if (details) {
    diagnosticCounter += 1;
    const diagId = `diag_${Date.now().toString(36)}_${diagnosticCounter}`;
    const toggle = node('button', 'btn btn-ghost error-details-toggle', '[VIEW DETAILS]');
    (toggle as HTMLButtonElement).type = 'button';
    const panel = node('div', 'error-details');
    panel.hidden = true;
    const lines = [
      `Error code: ${details.code}`,
      `Time: ${new Date().toISOString()}`,
      `Subsystem: ${details.subsystem}`,
      `Diagnostic ID: ${diagId}`,
      ...Object.entries(details.technical ?? {}).map(([k, v]) => `${k}: ${v}`),
    ];
    panel.textContent = lines.join('\n');
    toggle.addEventListener('click', () => {
      panel.hidden = !panel.hidden;
      toggle.textContent = panel.hidden ? '[VIEW DETAILS]' : '[HIDE DETAILS]';
    });
    body.appendChild(document.createElement('br'));
    body.appendChild(toggle);
    body.appendChild(panel);
    diag('ERROR', details.subsystem.toUpperCase(), `${details.code} (details available in-app, diagnostic ${diagId})`);
  }
  const stick = atBottom();
  transcript.appendChild(wrap);
  if (stick) transcript.scrollTop = transcript.scrollHeight;
}

// ---------------------------------------------------------------------------
// SEND FILE (secure transfer, spec 24 / phase 71): one user-selected file,
// one explicitly chosen destination, explicit confirmation. Nothing silent.
// ---------------------------------------------------------------------------
const sendFileInput = document.createElement('input');
sendFileInput.type = 'file';
sendFileInput.hidden = true;
sendFileInput.setAttribute('aria-hidden', 'true');
document.body.appendChild(sendFileInput);

async function sendFileTo(deviceId: string, deviceName: string, file: File): Promise<void> {
  const confirmText = `Send "${file.name}" (${Math.max(1, Math.round(file.size / 1024))} KB) to ${deviceName}?\n\nThe phone must approve before the file is transferred. Transfer is verified by checksum.`;
  if (!window.confirm(confirmText)) return;
  print('ok', 'BY AI', 'Waiting for approval on the phone…');
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await byai.companion.sendFile({ deviceId, name: file.name, data: bytes.buffer as ArrayBuffer });
    if (result.ok) {
      print('ok', 'BY AI', `"${file.name}" was delivered and verified.`);
    } else if (result.status === 'REJECTED') {
      showFriendlyError('The transfer was declined on the phone.', { code: 'TRANSFER_REJECTED', subsystem: 'file-transfer' });
    } else if (result.status === 'EXPIRED') {
      showFriendlyError('The file transfer request expired.', { code: 'TRANSFER_EXPIRED', subsystem: 'file-transfer' });
    } else {
      showFriendlyError(result.error ?? 'BY AI couldn\u2019t complete that request.', { code: result.status ?? 'TRANSFER_FAILED', subsystem: 'file-transfer' });
    }
  } catch (err) {
    showFriendlyError('BY AI couldn\u2019t complete that request.', { code: 'TRANSFER_FAILED', subsystem: 'file-transfer' });
    diag('ERROR', 'COMPANION', errText(err));
  }
}

function pickAndSendFile(): void {
  void (async () => {
    try {
      const view = await byai.companion.status();
      if (!view.devices.length) {
        showFriendlyError('Pair a phone first — there is no device to send to.', { code: 'NO_DEVICE', subsystem: 'file-transfer' });
        return;
      }
      const device = view.devices.length === 1 ? view.devices[0] : await chooseDevice(view.devices);
      if (!device) return;
      sendFileInput.onchange = () => {
        const file = sendFileInput.files?.[0];
        sendFileInput.value = '';
        if (file) void sendFileTo(device.deviceId, device.name, file);
      };
      sendFileInput.click();
    } catch {
      showFriendlyError('BY AI couldn\u2019t complete that request.', { code: 'DEVICE_LIST_FAILED', subsystem: 'file-transfer' });
    }
  })();
}

function chooseDevice(devices: Array<{ deviceId: string; name: string }>): Promise<{ deviceId: string; name: string } | null> {
  const name = window.prompt(`Send to which device?\n${devices.map((d, i) => `${i + 1}. ${d.name}`).join('\n')}\nEnter a number:`);
  if (!name) return Promise.resolve(null);
  const idx = Number(name.trim()) - 1;
  return Promise.resolve(devices[idx] ?? null);
}

const sendFileBtn = document.getElementById('btn-companion-sendfile');
sendFileBtn?.addEventListener('click', () => pickAndSendFile());

void boot();
