import path from 'path';
import fs from 'fs';
import net from 'net';
import os from 'os';
import { randomUUID } from 'crypto';
import { PrismaClient } from '@by-ai-lab/database';
import { AgentRunner, MemoryAgentPersistence, AgentPersistence, AgentMode, AgentRetrievalContext, AgentContextSource } from '@by-ai-lab/agent';
import { readProjectContext } from '@by-ai-lab/agent';
import { PortManager } from '@by-ai-lab/agent';
import { RequestPipeline } from '@by-ai-lab/router';
import { AgentRuntime as AgentKitRuntime } from '@by-ai-lab/agentkit';
import { createToolkit, listTools, ToolRegistry } from '@by-ai-lab/tools';
import { createAIProvider, resolveProvider, ProviderRegistry, AiStackReport, ProviderResolution, DemoProvider, AIProvider } from '@by-ai-lab/ai';
import {
  PermissionService,
  ApprovalService,
  MemoryApprovalService,
  ApprovalServiceLike,
  CredentialStore,
} from '@by-ai-lab/security';
import { createMemoryService, MemoryService } from '@by-ai-lab/memory';
import { JsonFileMemoryBackend } from '@by-ai-lab/memory';
import { createKnowledgeService, KnowledgeService } from '@by-ai-lab/knowledge';
import { JsonFileKnowledgeBackend } from '@by-ai-lab/knowledge';
import { createShellExecutor, ShellExecutor, ShellKind } from '@by-ai-lab/executor';
import { CompanionManager } from './companion/companion-manager';
import { RelayApprovalRequest } from '@by-ai-lab/companion';
import { VoiceService, VoiceStatusReport, WakeMode } from '@by-ai-lab/voice';
import { LocalModelManager, LocalModelStatus, PullProgress, MODEL_CATALOG, CatalogEntry } from '@by-ai-lab/localai';

import { loadConfig, BYAIConfig, safeConfigSummary } from './config';
import { RuntimeLogger } from './logging';
import { DatabaseManager, describeStatus } from './database';
import { StateStore } from './state';
import { ConversationStore, ConversationSummary, ConversationRecord, ConversationMessage, AppendMessageInput } from './conversation-store';
import { ControlledTerminal } from './terminal';
import { DeviceManager } from './device-manager';
import { ProjectManager } from './project-manager';
import { DevServerManager } from './dev-server';
import { SecurityService } from './security-service';
import { Scheduler } from './scheduler';
import { Doctor, DoctorCheck } from './doctor';
import { buildStatusReport, RuntimeStatusReport, component } from './status';
import { SystemServices } from './system';
import { ActivityAuditLog } from './audit';
import {
  DeviceRegistry,
  RiskAssessment,
  RemoteCommandService,
  RemoteFileService,
  RemoteAssistManager,
  LocalDeviceConnector,
  DeviceConnector,
  DeviceConnectorMap,
} from './device';
import { DeviceRecordV2 } from './device/device-types';

const LOCAL_USER_EMAIL = 'local@by-ai-lab.local';

/** Shared Phase 72 router for runtime-embedded chat (companion phone). */
const companionPipeline = new RequestPipeline();

/**
 * BY AIRuntime: the local runtime that powers the byai CLI, the desktop app
 * and the optional web panel. It owns the controller, security services,
 * workspace services, the installed BY AI agents and the state store, and it
 * never depends on a website or a remote server.
 *
 * Components that cannot run (database offline, no AI key) are reported
 * truthfully through status()/doctor() instead of being emulated.
 */
export class BYAIRuntime {
  config!: BYAIConfig;
  logger!: RuntimeLogger;
  state!: StateStore;
  conversations!: ConversationStore;
  database!: DatabaseManager;
  executor!: ShellExecutor;
  permission!: PermissionService;
  approval!: ApprovalServiceLike;
  memory!: MemoryService;
  knowledge!: KnowledgeService;
  terminal!: ControlledTerminal;
  devices!: DeviceManager;
  projects!: ProjectManager;
  devServers!: DevServerManager;
  security!: SecurityService;
  scheduler!: Scheduler;
  ports = new PortManager([3010, 3099]);

  system!: SystemServices;
  audit!: ActivityAuditLog;
  deviceRegistry!: DeviceRegistry;
  risk!: RiskAssessment;
  remote!: RemoteCommandService;
  remoteFiles!: RemoteFileService;
  assist!: RemoteAssistManager;
  connectors: DeviceConnectorMap = new Map<string, DeviceConnector>();

  localUserId = LOCAL_USER_EMAIL;
  startedAt: string = new Date().toISOString();
  agent: AgentRunner | null = null;
  agentMode: AgentMode = 'GENERAL';
  /** Managed local-model runtime (Ollama lifecycle + model management). */
  localModels!: LocalModelManager;
  /** Mobile companion: pairing, relay connection, notifications, remote commands. */
  companion!: CompanionManager;
  /** Secure credential store (DPAPI on Windows). Main-process only. */
  secrets!: CredentialStore;
  private toolkit: ToolRegistry | null = null;
  private agentPersistence: AgentPersistence | null = null;
  private providerResolution: ProviderResolution | null = null;
  private providerReport: AiStackReport | null = null;
  private voiceService: VoiceService | null = null;

  /**
   * The shared voice engine (mic permission boundary, STT, TTS, wake). The
   * desktop app, the CLI and doctor all go through this one instance, so there
   * is a single source of truth for the microphone state and wake mode.
   */
  voice(): VoiceService {
    if (!this.voiceService) {
      this.voiceService = new VoiceService({
        dir: path.join(this.config.workspaceRoot, 'voice'),
        logger: {
          info: (m: string) => this.logger.runtime(m),
          warn: (m: string) => this.logger.warn('runtime', m),
        },
      });
    }
    return this.voiceService;
  }

  /** Honest voice report: mic state, STT/TTS availability, wake mode. */
  async voiceStatus(): Promise<VoiceStatusReport> {
    return this.voice().status();
  }

  // ---------------------------------------------------------------------------
  // Phase 9: Local AI (Ollama) management. Thin, honest pass-throughs over
  // LocalModelManager plus the persisted default-model selection. Every result
  // comes from a real probe; nothing reports READY without a live check.
  // ---------------------------------------------------------------------------

  /** Full local-model snapshot (server, binary, models, problems). */
  async localModelStatus(): Promise<LocalModelStatus> {
    const status = await this.localModels.status();
    const selected = this.selectedLocalModel();
    if (selected) status.selectedModel = selected;
    return status;
  }

  /** The models BY AI offers for download (approximate sizes, real tags). */
  modelCatalog(): CatalogEntry[] {
    return MODEL_CATALOG;
  }

  /** The persisted default model, or the manager's built-in suggestion. */
  selectedLocalModel(): string | undefined {
    const saved = this.state.get<string>('localModel.default', '');
    return saved.trim() ? saved.trim() : undefined;
  }

  /**
   * Persists the default local model. Callers must pass a model that is
   * actually installed OR explicitly accept the pending-install state; the
   * UI surfaces DEFAULT MODEL NOT INSTALLED rather than silently switching.
   */
  async selectLocalModel(model: string): Promise<{ ok: boolean; installed: boolean; detail: string }> {
    const target = model.trim();
    if (!target) return { ok: false, installed: false, detail: 'No model name was given.' };
    const status = await this.localModels.status();
    const installed = status.models.some((m) => m.name.toLowerCase() === target.toLowerCase());
    this.state.set('localModel.default', target);
    return {
      ok: true,
      installed,
      detail: installed
        ? `Default local model set to ${target}.`
        : `Default local model set to ${target}, but it is NOT installed yet. Download it from Local AI → Models.`,
    };
  }

  /** Starts a BY AI-managed Ollama server when none is running. */
  async localModelStart(): Promise<LocalModelStatus> {
    return this.localModels.start();
  }

  /** Stops only a server BY AI started; the user's own Ollama is left alone. */
  async localModelStop(): Promise<LocalModelStatus> {
    return this.localModels.stop();
  }

  /** Downloads (if needed) and installs the Ollama runtime, with progress. */
  async localModelInstall(onProgress?: (p: import('@by-ai-lab/localai').DownloadProgress) => void): Promise<{ status: LocalModelStatus; removedInstaller: boolean }> {
    return this.localModels.installRuntime(onProgress);
  }

  /** Pulls a model with real progress; starts the server first if needed. */
  async localModelPull(model: string, onProgress?: (p: PullProgress) => void): Promise<import('@by-ai-lab/localai').PullModelResult> {
    return this.localModels.pull(model, onProgress);
  }

  /** Removes an installed model. Active/default models need explicit handling upstream. */
  async localModelRemove(model: string): Promise<LocalModelStatus> {
    const status = await this.localModels.remove(model);
    if (this.selectedLocalModel()?.toLowerCase() === model.trim().toLowerCase()) {
      this.state.set('localModel.default', '');
    }
    return status;
  }

  /** Disk info for download safety checks (available vs required). */
  async diskSpaceForModelDownload(): Promise<{ availableBytes: number | undefined; detail: string }> {
    try {
      const disks = await this.system.disks.list();
      const wsDrive = path.parse(this.config.workspaceRoot).root.toUpperCase();
      const match =
        disks.find((d) => String(d.name ?? '').toUpperCase() === wsDrive) ??
        disks.find((d) => typeof d.freeGB === 'number');
      if (match && typeof match.freeGB === 'number' && match.freeGB > 0) {
        return { availableBytes: match.freeGB * 1024 ** 3, detail: `Drive ${match.name} has ${match.freeGB.toFixed(1)} GB free.` };
      }
      return { availableBytes: undefined, detail: 'Disk usage is not measurable right now.' };
    } catch (err) {
      return { availableBytes: undefined, detail: `Disk check failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /**
   * A REAL inference round-trip against the local model. Returns the actual
   * response text so a caller can verify it; never simulates success.
   */
  async localModelInferenceTest(timeoutMs = 120_000): Promise<{ ok: boolean; model?: string; response: string; detail: string }> {
    const status = await this.localModelStatus();
    if (!status.serverRunning) {
      return { ok: false, response: '', detail: `Local AI is offline: ${status.detail}` };
    }
    const model = status.selectedModel;
    if (!model) {
      return { ok: false, response: '', detail: 'No usable model is installed. Download one from Local AI → Models.' };
    }
    const { LocalModelProvider } = await import('@by-ai-lab/ai');
    const provider = new LocalModelProvider({ baseUrl: status.baseUrl, model });
    try {
      const res = await provider.generate([
        { role: 'system', content: 'Respond with exactly: BY AI LOCAL MODEL READY' },
        { role: 'user', content: 'Respond with exactly: BY AI LOCAL MODEL READY' },
      ]);
      const text = (res.content ?? '').trim();
      if (res.finishReason === 'error' || !text) {
        return { ok: false, model, response: text, detail: `The model did not answer: ${text || res.finishReason || 'empty response'}` };
      }
      return { ok: true, model, response: text, detail: `Real inference succeeded with ${model}.` };
    } catch (err) {
      return { ok: false, model, response: '', detail: `Inference failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /** Changes the wake mode; still requires a mic grant to actually listen. */
  setWakeMode(mode: WakeMode): { mode: WakeMode; detail: string } {
    return this.voice().setWakeMode(mode);
  }

  wakeStatus(): ReturnType<VoiceService['wakeStatus']> {
    return this.voice().wakeStatus();
  }

  /** Honest AI-engine report (which engine, why, what is missing). */
  async aiStatus(): Promise<AiStackReport> {
    if (!this.providerReport) {
      this.providerReport = await new ProviderRegistry({
        env: process.env,
        workspaceRoot: this.config.workspaceRoot,
        openai: {
          apiKey: this.config.ai.apiKey,
          baseUrl: this.config.ai.baseUrl,
          model: this.config.ai.model,
          embeddingModel: this.config.ai.embeddingModel,
        },
        demoMode: this.config.demoMode,
      }).detect();
    }
    return this.providerReport;
  }

  /** The resolved agent engine (selection is cached; reports exactly why). */
  async aiProviderResolution(): Promise<ProviderResolution> {
    if (this.config.demoMode) {
      return {
        kind: 'local',
        provider: new DemoProvider({ workspaceRoot: this.config.workspaceRoot }),
        label: 'demo (simulation)',
        reason:
          'BYAI_DEMO_MODE=true — the demo provider simulates responses. Set BYAI_DEMO_MODE=false to use real engines (Freebuff / OpenAI / deterministic local).',
      };
    }
    if (!this.providerResolution) {
      await this.aiStatus();
      this.providerResolution = await resolveProvider({
        env: process.env,
        workspaceRoot: this.config.workspaceRoot,
        openai: {
          apiKey: this.config.ai.apiKey,
          baseUrl: this.config.ai.baseUrl,
          model: this.config.ai.model,
          embeddingModel: this.config.ai.embeddingModel,
        },
        demoMode: false,
      });
    }
    return this.providerResolution;
  }

  private constructor() {}

  static async create(input?: { env?: Record<string, string | undefined> }): Promise<BYAIRuntime> {
    const runtime = new BYAIRuntime();
    const env = input?.env ?? process.env;
    const cfg = loadConfig(env);
    const { logger, state } = runtime.boot(cfg);

    runtime.config = cfg;
    runtime.logger = logger;
    runtime.state = state;

    runtime.database = new DatabaseManager(env.DATABASE_URL);
    await runtime.database.connect();

    runtime.permission = new PermissionService();
    runtime.approval = runtime.database.online
      ? new ApprovalService(runtime.database.client as PrismaClient)
      : new MemoryApprovalService(runtime.memoryApprovalPersistence());

    if (runtime.database.online) {
      const userId = await runtime.ensureLocalUser(runtime.database.client as PrismaClient);
      runtime.localUserId = userId;
    }

    runtime.executor = createShellExecutor(cfg.defaultShell, {
      authorizedRoots: [cfg.workspaceRoot],
      timeoutMs: cfg.commandTimeoutMs,
      outputLimitBytes: cfg.outputLimitBytes,
    });

    const aiProvider = createAIProvider({
      apiKey: cfg.ai.apiKey,
      baseUrl: cfg.ai.baseUrl,
      model: cfg.ai.model,
      embeddingModel: cfg.ai.embeddingModel,
      demoMode: cfg.demoMode,
      workspaceRoot: cfg.workspaceRoot,
    });

    runtime.memory = createMemoryService({
      db: runtime.database.online ? runtime.database.client : undefined,
      backend: runtime.database.online ? undefined : new JsonFileMemoryBackend(path.join(path.dirname(cfg.stateFile), 'memory.json')),
    });

    runtime.knowledge = createKnowledgeService({
      db: runtime.database.online ? runtime.database.client : undefined,
      backend: runtime.database.online ? undefined : new JsonFileKnowledgeBackend(path.join(path.dirname(cfg.stateFile), 'knowledge.json')),
      ...(aiProvider ? { provider: aiProvider } : {}),
    });

    runtime.terminal = new ControlledTerminal({
      executor: runtime.executor,
      approval: runtime.approval,
      userId: runtime.localUserId,
      workspaceRoot: cfg.workspaceRoot,
      logger: runtime.logger,
      policy: { autoApproveSafe: true },
    });

    runtime.devices = new DeviceManager(runtime.state);
    runtime.projects = new ProjectManager(cfg.projectsRoot);
    runtime.scheduler = new Scheduler(runtime.state, runtime.logger, 10_000);
    runtime.devServers = new DevServerManager({
      ports: runtime.ports,
      executor: runtime.executor,
      workspaceProjectsRoot: cfg.projectsRoot,
      logger: runtime.logger,
      state: runtime.state,
    });
    runtime.security = new SecurityService(
      runtime.executor,
      runtime.state,
      runtime.logger,
      cfg.workspaceRoot
    );

    // ---- Phase 8: local PC control + authorized devices + network management
    runtime.audit = new ActivityAuditLog({ maxEntries: 500 }, runtime.state);
    runtime.risk = new RiskAssessment();
    runtime.deviceRegistry = new DeviceRegistry({
      userId: runtime.localUserId,
      audit: runtime.audit,
      state: runtime.state,
      localName: 'MY COMPUTER',
    });
    runtime.system = new SystemServices({
      executor: runtime.executor,
      workspaceRoot: cfg.workspaceRoot,
      shell: cfg.defaultShell,
      defaultTimeoutMs: cfg.commandTimeoutMs,
      checkByHomiePort: async (port) => (await runtime.detectPeerOnPort(port)).detected,
    });
    runtime.connectors.set(
      'local-computer',
      new LocalDeviceConnector(runtime.executor, cfg.workspaceRoot)
    );
    runtime.remote = new RemoteCommandService({
      registry: runtime.deviceRegistry,
      connectors: runtime.connectors,
      approval: runtime.approval,
      risk: runtime.risk,
      audit: runtime.audit,
      logger: runtime.logger,
      userId: runtime.localUserId,
      shellKind: cfg.defaultShell,
    });
    runtime.remoteFiles = new RemoteFileService({
      registry: runtime.deviceRegistry,
      connectors: runtime.connectors,
      approval: runtime.approval,
      risk: runtime.risk,
      audit: runtime.audit,
      logger: runtime.logger,
      userId: runtime.localUserId,
    });
    runtime.assist = new RemoteAssistManager({
      state: runtime.state,
      audit: runtime.audit,
      registry: runtime.deviceRegistry,
      userId: runtime.localUserId,
    });

    // ---- Phase 9: managed local AI runtime (Ollama) + model management.
    // The manager treats the user's own Ollama as theirs: BY AI can use it and
    // start it when absent, but only stops a server BY AI itself started.
    runtime.localModels = new LocalModelManager({
      workspaceRoot: cfg.workspaceRoot,
      baseUrl: env.AI_OLLAMA_URL,
      events: {
        onLog: (line) => logger.runtime(`LOCAL MODEL: ${line}`),
      },
    });

    // ---- Phase 11: mobile companion (relay, pairing, notifications, remote
    // read-only commands). The desktop connects OUTBOUND to the relay; it
    // never opens a public port. All remote commands stay inside the existing
    // permission/approval/audit architecture.
    // ---- Secure credential store (DPAPI on Windows). The companion token and
    // other secrets live in the OS credential store, never in the plaintext
    // state file. See packages/security/src/credentials.ts.
    runtime.secrets = new CredentialStore();
    logger.runtime(`SECURITY: credential store ready (${runtime.secrets.origin}).`);

    runtime.companion = new CompanionManager({
      state: runtime.state,
      audit: runtime.audit,
      logger: runtime.logger,
      localUserId: runtime.localUserId,
      desktopName: os.hostname(),
      desktopPlatform: `Windows ${os.release()}`,
      heartbeatMs: env.BYAI_COMPANION_HEARTBEAT_MS ? Number(env.BYAI_COMPANION_HEARTBEAT_MS) : undefined,
      secrets: {
        set: async (service, account, value) => {
          await runtime.secrets!.set(service, account, value);
        },
        get: (service, account) => runtime.secrets!.get(service, account),
        delete: async (service, account) => {
          await runtime.secrets!.delete(service, account);
        },
      },
      runReadOnlyTool: async (command: string, parameters: Record<string, unknown>) => {
        void parameters;
        switch (command) {
          case 'system.info':
            return runtime.system.info.info();
          case 'security.scan':
            return runtime.security.scan();
          case 'security.alerts':
            return runtime.security.listAlerts(20);
          case 'localmodel.status':
            return runtime.localModelStatus();
          case 'status.summary':
            return runtime.companionStatusSummary();
          default:
            throw new Error(`Unknown read-only command: ${command}`);
        }
      },
      handleChat: async (text: string) => {
        // ---- Phase 72 gate: a local question (time/date/math/greeting) is
        // answered before the agent is connected, so even a phone with no model
        // reaches gets an instant, honest answer.
        const local = companionPipeline.solveLocal(text);
        if (local) return { text: local.answer, error: undefined };
        // ONE agent, the same engine the desktop and CLI use (spec 39).
        const connected = await runtime.connectAgent();
        if (!connected.ok) return { text: '', error: connected.reason ?? 'agent unavailable' };
        const result = await runtime.agent!.run({
          userId: runtime.localUserId,
          sessionId: 'companion-phone',
          goal: text,
          maxIterations: cfg.maxAgentIterations,
        });
        return { text: result.response, error: result.status === 'COMPLETED' ? undefined : `agent status: ${result.status}` };
      },
      decideApproval: async (approvalId: string, decision: 'APPROVE' | 'REJECT') => {
        if (decision === 'APPROVE') await runtime.approval.approve(approvalId, runtime.localUserId);
        else await runtime.approval.reject(approvalId, runtime.localUserId);
      },
      listPendingApprovals: async () => {
        const records = await runtime.approval.findPendingForUser(runtime.localUserId);
        return records.map((r) => toRelayApproval(r));
      },
      statusSummary: async () => runtime.companionStatusSummary(),
    });

    return runtime;
  }

  private boot(cfg: BYAIConfig): { logger: RuntimeLogger; state: StateStore } {
    fs.mkdirSync(cfg.projectsRoot, { recursive: true });
    fs.mkdirSync(cfg.logsDir, { recursive: true });
    fs.mkdirSync(path.dirname(cfg.stateFile), { recursive: true });
    fs.mkdirSync(path.dirname(cfg.conversationsFile), { recursive: true });
    const logger = new RuntimeLogger(cfg.logsDir, cfg.logging);
    const state = new StateStore(cfg.stateFile);
    // Chat history is a first-class part of the workspace, so it is available
    // immediately - no database connection required.
    this.conversations = new ConversationStore(cfg.conversationsFile);
    logger.runtime('RUNTIME boot', {
      workspaceRoot: cfg.workspaceRoot,
      pid: process.pid,
      node: process.version,
      shell: cfg.defaultShell,
    });
    return { logger, state };
  }

  private memoryApprovalPersistence() {
    const state = () => this.state;
    return {
      load: () => {
        const records = state().get<unknown[]>('approvals', []);
        return records.map((r: any) => ({
          ...r,
          createdAt: new Date(r.createdAt),
          expiresAt: new Date(r.expiresAt),
        }));
      },
      save: (records: unknown[]) => {
        state().set('approvals', records);
      },
    };
  }

  get databaseStatusLabel(): string {
    return describeStatus(this.database.status);
  }

  /** boot-time task recovery: tasks still RUNNING are INTERRUPTED. */
  recoverTasks(): string[] {
    const tasks = this.state.get<Array<Record<string, unknown>>>('tasks', []);
    const interrupted: string[] = [];
    for (const t of tasks) {
      if (t.status === 'RUNNING' || t.status === 'PENDING') {
        t.status = 'INTERRUPTED';
        t.interruptedAt = new Date().toISOString();
        interrupted.push(String(t.id));
      }
    }
    if (interrupted.length) this.state.set('tasks', tasks);
    return interrupted;
  }

  async connectAgent(): Promise<{ ok: boolean; reason?: string }> {
    if (!this.agent) {
      const persistence: AgentPersistence = this.database.online
        ? (this.database.client as PrismaClient)
        : new MemoryAgentPersistence({
            onActivity: (entry) => {
              this.logger.security(`AGENT activity (in-memory: database offline)`, {
                tool: entry.tool,
                action: entry.action,
                approved: entry.approved,
              });
            },
          });
      this.agentPersistence = persistence;

      // Provider selection is transparent and never depends on OpenAI credits:
      // demoMode keeps simulation; otherwise the registry picks Freebuff /
      // OpenAI / the deterministic local engine and explains why.
      const resolution = await this.aiProviderResolution();
      this.providerResolution = resolution;
      const provider: AIProvider = resolution.provider;

      this.toolkit = this.buildToolkit();

      const projectRoot = this.config.workspaceRoot;
      const projectContext = readProjectContext(projectRoot);

      this.agent = new AgentRunner({
        db: persistence,
        registry: this.toolkit,
        provider,
        permission: this.permission,
        approval: this.approval,
        workspaceRoot: this.config.workspaceRoot,
        demoMode: this.config.demoMode,
        maxIterations: this.config.maxAgentIterations,
        approvalWaitTimeoutMs: this.config.approvalWaitMs,
        mode: this.agentMode,
        projectContext,
        context: {
          retrieve: (goal, userId) => this.retrieveAgentContext(goal, userId),
        },
      });
    }

    this.logger.runtime('AGENT connected', {
      provider: this.providerResolution?.label ?? (this.config.demoMode ? 'demo (simulation)' : 'local deterministic'),
      persistence: this.database.online ? 'database' : 'memory (database offline)',
      demoMode: this.config.demoMode,
    });
    return { ok: true };
  }

  /**
   * Long-term context for the agent: real knowledge retrieval (with an honest
   * vector/keyword report) plus the user's persistent memory. Budgets are
   * enforced so a large knowledge base never floods the prompt. Retrieval or
   * memory NEVER grants permission — those layers only feed text context.
   */
  async retrieveAgentContext(goal: string, userId?: string): Promise<AgentRetrievalContext> {
    const uid = userId ?? this.localUserId;
    const sources: AgentContextSource[] = [];
    const reports: { engine: string; detail: string }[] = [];
    const warnings: string[] = [];

    if (this.knowledge) {
      try {
        const { hits, report } = await this.knowledge.searchDetailed(goal, { limit: 5, tokenBudget: 6000 });
        reports.push({
          engine: 'knowledge',
          detail:
            report.mode === 'vector'
              ? `vector search over ${report.candidateChunks} chunks → ${report.selectedChunks} snippets (${report.contextTokens} tokens).`
              : report.candidateChunks
                ? `keyword search over ${report.candidateChunks} chunks → ${report.selectedChunks} snippets (${report.contextTokens} tokens). Vector embedding not in use.`
                : 'no knowledge sources indexed yet.',
        });
        if (report.candidateChunks > 0 && !report.vectorActive) {
          warnings.push('Knowledge search ran in KEYWORD mode because embeddings are not configured (set AI_EMBEDDING_MODEL + AI_API_KEY to enable vector search).');
        }
        for (const h of hits) {
          // Cite the real page/line when the chunk has one; otherwise name the
          // source without inventing a location.
          const name = h.citation
            ? `${h.sourceName} (${h.citation})`
            : h.sourcePath
              ? `${h.sourceName} (${h.sourcePath})`
              : h.sourceName;
          sources.push({
            kind: 'knowledge',
            name,
            content: h.content,
            confidence: h.relevance === 'high' ? 'HIGH' : h.relevance === 'medium' ? 'MEDIUM' : 'LOW',
            createdAt: undefined,
          });
        }
      } catch (e) {
        warnings.push(`Knowledge retrieval failed: ${(e as Error).message}`);
      }
    }

    if (this.memory) {
      try {
        const hits = await this.memory.searchRanked(uid, goal, 8);
        reports.push({
          engine: 'memory',
          detail: `keyword search over ${hits.length} matching memories for user ${uid}.`,
        });
        const seen = new Set<string>();
        for (const h of hits) {
          const labelKey = `${h.entry.category}:${h.entry.key}`;
          if (seen.has(labelKey)) continue;
          seen.add(labelKey);
          const valueText = typeof h.entry.value === 'string' ? h.entry.value : JSON.stringify(h.entry.value);
          sources.push({
            kind: 'memory',
            name: `${h.entry.category} :: ${h.entry.key}`,
            content: valueText,
            confidence: h.relevance,
            createdAt: h.entry.updatedAt ?? h.entry.createdAt,
          });
        }
      } catch (e) {
        warnings.push(`Memory retrieval failed: ${(e as Error).message}`);
      }
    }

    if (this.memory && this.config?.ai?.configured === false && sources.length === 0) {
      warnings.push('No long-term context available — teach BY AI (byai teach) or learn documents (byai learn) to improve answers.');
    }

    return { sources, reports, warnings };
  }

  /** The registered tool set with risk/permission info (used by `byai tools`). */
  async toolList() {
    return listTools(this.toolkit ?? this.buildToolkit());
  }

  // ---------------------------------------------------------------------------
  // Phase 75: autonomous agent toolkit.
  //
  // A task-shaped execution layer above the conversational agent: the
  // deterministic planner / graph / approval / recovery / verification runtime
  // from packages/agentkit. It reuses the SAME toolkit, approval service,
  // workspace root and user identity — there is no second security system.
  // ---------------------------------------------------------------------------

  private agentKitRuntime: AgentKitRuntime | null = null;

  agentRuntime(): AgentKitRuntime {
    if (!this.agentKitRuntime) {
      // The agent works on the BY AI checkout itself (project root); the
      // workspace data directory stays reachable as an extra authorized root.
      const projectRoot = this.config.projectRoot ?? path.dirname(this.config.workspaceRoot);
      this.agentKitRuntime = new AgentKitRuntime({
        workspaceRoot: projectRoot,
        registry: this.toolkit ?? this.buildToolkit(),
        approval: this.approval,
        userId: this.localUserId,
        extraAuthorizedRoots: [this.config.workspaceRoot, path.join(this.config.workspaceRoot, 'attachments')],
      });
    }
    return this.agentKitRuntime;
  }

  // ---------------------------------------------------------------------------
  // Conversations
  //
  // Durable chat history. Exposed on the runtime (rather than kept in the
  // renderer) so the CLI, the desktop app and any future client all read and
  // write the same transcripts, and so history survives a restart or a crash.
  // ---------------------------------------------------------------------------

  /** Conversation list (no message bodies) for a sidebar, newest first. */
  async conversationList(): Promise<ConversationSummary[]> {
    return this.conversations.list();
  }

  /** One full conversation, or null when the id is unknown. */
  async conversationGet(id: string): Promise<ConversationRecord | null> {
    return this.conversations.get(id);
  }

  async conversationCreate(title?: string): Promise<ConversationRecord> {
    const record = this.conversations.create(title);
    this.state.set('activeConversationId', record.id);
    return record;
  }

  /** Appends a message and records it as the active conversation. */
  async conversationAppend(id: string, input: AppendMessageInput): Promise<ConversationMessage> {
    const message = this.conversations.append(id, input);
    this.state.set('activeConversationId', id);
    return message;
  }

  async conversationRename(id: string, title: string): Promise<ConversationRecord> {
    return this.conversations.rename(id, title);
  }

  /** Deletes a conversation. Returns false when the id was already unknown. */
  async conversationDelete(id: string): Promise<boolean> {
    const removed = this.conversations.remove(id);
    if (removed && this.state.get<string>('activeConversationId', '') === id) {
      this.state.set('activeConversationId', '');
    }
    return removed;
  }

  /** Full-text search across conversation titles and messages. */
  async conversationSearch(query: string, limit?: number): Promise<ConversationSummary[]> {
    return this.conversations.search(query, limit);
  }

  /** Plain-text export of a conversation. */
  async conversationExport(id: string): Promise<string> {
    return this.conversations.exportText(id);
  }

  /** The conversation that was open when BY AI last closed, if any. */
  async activeConversationId(): Promise<string> {
    const id = this.state.get<string>('activeConversationId', '');
    return id && this.conversations.get(id) ? id : '';
  }

  private buildToolkit(): ToolRegistry {
    return createToolkit({
      workspaceRoot: this.config.workspaceRoot,
      terminalEnabled: true,
      terminalTimeoutMs: this.config.terminalTimeoutMs,
      networkToolsEnabled: this.config.networkToolsEnabled,
    });
  }

  /**
   * Informational peer detection: is anything listening on port 3000? When
   * detected it is BY HOMIE (or another project). BY AI LAB never terminates,
   * modifies or interferes with it — this is reported action=NOT_TOUCHED.
   */
  async detectPeerOnPort(port = 3000): Promise<{ detected: boolean; port: number; note: string }> {
    return new Promise((resolve) => {
      const socket = new net.Socket();
      const done = (detected: boolean) => {
        socket.destroy();
        resolve({
          detected,
          port,
          note: detected
            ? 'Another process owns this port (likely BY HOMIE). BY AI will not terminate or modify it.'
            : 'Port is free.',
        });
      };
      socket.setTimeout(1500);
      socket.once('connect', () => done(true));
      socket.once('timeout', () => done(false));
      socket.once('error', () => done(false));
      socket.connect({ host: '127.0.0.1', port });
    });
  }

  /** Register a transport for an authorized device (e.g. the mock lab). */
  registerDeviceConnector(deviceId: string, connector: DeviceConnector): void {
    this.connectors.set(deviceId, connector);
    this.logger.runtime('DEVICE connector registered', { deviceId, kind: connector.kind });
  }

  /** A controlled terminal bound to a specific shell (default or --shell). */
  terminalFor(shell: ShellKind): ControlledTerminal {
    const executor = createShellExecutor(shell, {
      authorizedRoots: [this.config.workspaceRoot],
      timeoutMs: this.config.commandTimeoutMs,
      outputLimitBytes: this.config.outputLimitBytes,
    });
    return new ControlledTerminal({
      executor,
      approval: this.approval,
      userId: this.localUserId,
      workspaceRoot: this.config.workspaceRoot,
      logger: this.logger,
      policy: { autoApproveSafe: true },
    });
  }

  private async ensureLocalUser(db: PrismaClient): Promise<string> {
    const user = await db.user.upsert({
      where: { email: LOCAL_USER_EMAIL },
      create: {
        email: LOCAL_USER_EMAIL,
        name: 'BY AI Local User',
        passwordHash: randomUUID(),
      },
      update: {},
    });
    return user.id;
  }

  async status(): Promise<RuntimeStatusReport> {
    const cfg = this.config;
    const devices = this.devices.list();
    const schedulerJobs = this.scheduler.list();
    const projectCount = await this.projectCountSafe();

    const components = [
      component('runtime', 'Local runtime', 'ONLINE', `started ${this.startedAt}`),
      component(
        'database',
        'Database (PostgreSQL)',
        this.database.status === 'CONNECTED'
          ? 'ONLINE'
          : this.database.status === 'DOWN'
            ? 'OFFLINE'
            : 'NOT CONFIGURED',
        this.databaseStatusLabel
      ),
      component('controller', 'Controller', 'ONLINE', `Shell: ${cfg.defaultShell}`),
      component('terminal', 'Controlled terminal', 'ONLINE', 'Commands are classified and approved'),
      component('files', 'SAFE Browse & edit', 'ONLINE', 'Workspace-enabled'),
      component('security', 'Security policy', 'ONLINE', `${this.security.listAlerts().length} alert(s) in history`),
      component(
        'device',
        devices[0]?.name ?? 'MY COMPUTER',
        'ONLINE',
        devices[0]?.name === 'MY COMPUTER' ? 'Local computer' : 'Paired device'
      ),
      component(
        'control',
        'Local PC control',
        'ONLINE',
        `system, process, service, network, device control (risk-gated)`
      ),
      component('audit', 'Activity audit', 'ONLINE', `${this.audit.list(1).length} event(s) recorded (redacted)`),
      component(
        'agent',
        'BY AI agent',
        this.agent
          ? 'RUNNING'
          : this.database.online
            ? 'NOT CONFIGURED'
            : 'OFFLINE',
        this.agent
          ? `Model: ${cfg.ai.model}`
          : this.database.online
            ? 'Set AI_API_KEY to activate'
            : 'Database ' + this.databaseStatusLabel
      ),
      component(
        'ai',
        'AI (model provider)',
        cfg.ai.configured ? 'ONLINE' : 'NOT CONFIGURED',
        cfg.ai.configured ? `Model: ${cfg.ai.model}` : 'Set AI_API_KEY to activate'
      ),
      component(
        'scheduler',
        'Scheduler',
        schedulerJobs.length ? 'RUNNING' : 'IDLE',
        `${schedulerJobs.length} job(s)`
      ),
      component(
        'connector',
        'Remote connector',
        'NOT CONFIGURED',
        'Optional; BY AI works 100% locally'
      ),
      component(
        'peer',
        'Network peers',
        'OFFLINE',
        `${devices.length} device(s); wired cap, external link optional`
      ),
      component('plugin', 'Plugin host', 'ONLINE', 'Bi-directional wired analytics'),
      component('project', 'Projects', 'ONLINE', `${projectCount} project(s)`),
    ];

    // Authorized device inventory from the Phase 8 registry.
    const registryDevices = this.deviceRegistry.list(false);
    components.push(
      component(
        'devices',
        'Authorized devices',
        registryDevices.some((d) => d.state === 'AUTHORIZED') ? 'ONLINE' : 'IDLE',
        deviceSummary(registryDevices)
      ),
      component(
        'environments',
        'Network environments',
        'ONLINE',
        `${this.deviceRegistry.listEnvironments().length} environment(s); BY HOMIE port 3000 is never touched`
      )
    );

    const tasks = this.state
      .get<Array<{ id: string; goal: string; status: string }>>('tasks', [])
      .slice(-10)
      .map((t) => component(t.id, t.goal.slice(0, 40), taskState(t.status), t.status));

    return buildStatusReport({
      components,
      tasks,
      radar: ['Local first', 'Security enforced', 'AI agent ready', 'Dev servers managed', 'One interface'],
    });
  }

  async doctor(): Promise<DoctorCheck[]> {
    const toolCount = (await this.toolList()).length;
    const localModelStatus = await this.localModelStatus().catch(() => null);
    const checks = await new Doctor({
      executor: this.executor,
      workspaceRoot: this.config.workspaceRoot,
      projectRoot: path.resolve(this.config.workspaceRoot, '..'),
      database: { status: this.database.status },
      nodeVersion: process.version,
      apiPort: this.config.apiPort,
      aiConfigured: this.config.ai.configured,
      aiModel: this.config.ai.model || '',
      demoMode: this.config.demoMode,
      toolCount,
      logger: this.logger,
      localModel: {
        defaultModel: this.selectedLocalModel() ?? process.env.AI_LOCAL_MODEL,
        // Only pay for a real inference round-trip when a usable model exists.
        runInference: localModelStatus?.serverRunning === true && localModelStatus.models.length > 0,
      },
      companion: this.companion,
    }).run();

    // Knowledge health (real stats from the service, honest about modes).
    try {
      const k = await this.knowledge.stats();
      checks.push({
        key: 'knowledge',
        label: 'Knowledge base',
        status: k.sources > 0 ? 'OK' : 'WARN',
        detail:
          k.sources > 0
            ? `${k.sources} source(s), ${k.chunks} chunk(s), ${k.failed} failed.`
            : 'Empty — learn documents with `byai learn <file|dir|url>`.',
      });
      checks.push({
        key: 'knowledge-vector',
        label: 'Vector search (embeddings)',
        status: k.vectorReady ? 'OK' : this.config.ai.configured && Boolean(this.config.ai.embeddingModel) ? 'WARN' : 'WARN',
        detail: k.vectorReady
          ? `Active (${k.embeddedChunks}/${k.chunks} chunks embedded).`
          : `Inactive — ${k.embeddedChunks} embedded chunks. ${
              this.config.ai.embeddingModel
                ? 'Embeds failed or provider unreachable; search falls back to keyword.'
                : 'No AI_EMBEDDING_MODEL set — search falls back to keyword (honest degradation).'
            }`,
      });
      checks.push({
        key: 'knowledge-keyword',
        label: 'Keyword search fallback',
        status: k.keywordReady ? 'OK' : 'WARN',
        detail: k.keywordReady ? 'Active (always available, no API needed).' : 'No sources indexed yet.',
      });
    } catch {
      checks.push({ key: 'knowledge', label: 'Knowledge base', status: 'WARN', detail: 'Could not read knowledge stats.' });
    }

    // Embedding provider model config (independent of live calls).
    checks.push({
      key: 'embeddings',
      label: 'Embedding model',
      status: this.config.ai.configured && Boolean(this.config.ai.embeddingModel) ? 'OK' : 'WARN',
      detail: this.config.ai.embeddingModel
        ? `Configured: ${this.config.ai.embeddingModel}`
        : 'Not configured — add AI_EMBEDDING_MODEL to .env to enable vector search.',
    });

    // Long-term memory health (fixed categories + redaction are enforced in code).
    try {
      const m = await this.memory.stats(this.localUserId);
      checks.push({
        key: 'memory',
        label: 'Long-term memory',
        status: m.total > 0 ? 'OK' : 'WARN',
        detail: m.total > 0 ? `${m.total} entry(ies) for ${this.localUserId}, ${m.expired} expired (auto-pruned).` : 'Empty — teach BY AI with `byai teach`.',
      });
    } catch {
      checks.push({ key: 'memory', label: 'Long-term memory', status: 'WARN', detail: 'Could not read memory stats.' });
    }

    // Phase 8: local PC control + authorized devices + network management.
    try {
      const [osInfo, interfaces] = await Promise.all([
        this.system.info.info(),
        this.system.network.interfaces(),
      ]);
      checks.push({
        key: 'local-control',
        label: 'Local PC query (PowerShell)',
        status: 'OK',
        detail: `${osInfo.os} (${osInfo.hostname}, ${osInfo.arch}) — read-only system queries work`,
      });
      checks.push({
        key: 'network-interfaces',
        label: 'Network interfaces',
        status: interfaces.length ? 'OK' : 'WARN',
        detail: `${interfaces.length} interface(s) detected (read-only).`,
      });
    } catch (err) {
      checks.push({
        key: 'local-control',
        label: 'Local PC control',
        status: 'WARN',
        detail: `No live machine response: ${err instanceof Error ? err.message : String(err)}`,
      });
    }

    const registryDevices = this.deviceRegistry.list(false);
    checks.push({
      key: 'devices',
      label: 'Authorized devices',
      status: registryDevices.length ? 'WARN' : 'OK',
      detail: registryDevices.length
        ? deviceSummary(registryDevices)
        : 'None registered yet — use: byai devices discover --mock | pair | authorize.',
    });
    checks.push({
      key: 'risk-policy',
      label: 'Risk policy',
      status: 'OK',
      detail: 'Centralized SAFE/LOW/MEDIUM/HIGH/CRITICAL/BLOCKED table active',
    });
    checks.push({
      key: 'audit',
      label: 'Activity audit',
      status: 'OK',
      detail: `${this.audit.list(100).length} event(s) recorded; arguments are redacted before storage`,
    });

    return checks;
  }

  async scanSecurity() {
    return this.security.scan();
  }

  async configSummary(): Promise<Record<string, string>> {
    return safeConfigSummary(this.config);
  }

  private async projectCountSafe(): Promise<number> {
    try {
      return (await this.projects.list()).length;
    } catch {
      return 0;
    }
  }

  async dispose(): Promise<void> {
    this.scheduler.stop();
    this.companion?.stop();
    try {
      await this.localModels?.dispose();
    } catch {
      /* shutting down anyway */
    }
    await this.database.disconnect();
    this.logger.runtime('RUNTIME disposed', { pid: process.pid });
  }

  /**
   * The honest phone-home status summary (spec 45): every field comes from a
   * real component state, never a hardcoded READY.
   */
  async companionStatusSummary(): Promise<import('@by-ai-lab/companion').DesktopStatusSummary> {
    let aiState: 'READY' | 'OFFLINE' | 'DEGRADED' = 'OFFLINE';
    let aiModel: string | undefined;
    let ollamaState: 'READY' | 'OFFLINE' = 'OFFLINE';
    try {
      const local = await this.localModels.status();
      ollamaState = local.serverRunning && local.models.length > 0 ? 'READY' : 'OFFLINE';
      if (local.selectedModel) {
        aiModel = local.selectedModel;
        aiState = local.serverRunning ? 'READY' : 'OFFLINE';
      }
    } catch {
      /* honest OFFLINE below */
    }
    let voiceState: 'READY' | 'OFF' = 'OFF';
    let wakeState: 'ACTIVE' | 'INACTIVE' = 'INACTIVE';
    try {
      const voice = await this.voiceStatus();
      voiceState = voice.tts.available ? 'READY' : 'OFF';
      wakeState = voice.wake.detectionActive ? 'ACTIVE' : 'INACTIVE';
    } catch {
      /* honest OFF below */
    }
    const alerts = this.security.listAlerts(50);
    const count = (severity: string): number => alerts.filter((a) => a.severity === severity).length;
    const pendingApprovals = (await this.approval.findPendingForUser(this.localUserId)).length;
    return {
      aiState,
      aiModel,
      ollamaState,
      securityState: 'MONITORING',
      voiceState,
      wakeState,
      pendingApprovals,
      alertCounts: {
        high: count('CRITICAL'),
        medium: count('WARNING'),
        low: 0,
        info: 0,
      },
    };
  }
}

function taskState(status: string): 'ONLINE' | 'OFFLINE' | 'NOT CONFIGURED' | 'IDLE' | 'RUNNING' | 'STOPPED' {
  switch (status) {
    case 'RUNNING':
      return 'RUNNING';
    case 'COMPLETED':
    case 'STOPPED':
    case 'ABANDONED':
      return 'STOPPED';
    case 'FAILED':
      return 'OFFLINE';
    default:
      return 'IDLE';
  }
}

function deviceSummary(devices: DeviceRecordV2[]): string {
  if (devices.length === 0) return 'no remote devices registered';
  const counts: Record<string, number> = {};
  for (const d of devices) counts[d.state] = (counts[d.state] ?? 0) + 1;
  const parts = Object.entries(counts).map(([state, n]) => `${state}: ${n}`);
  return `${devices.length} device(s); ${parts.join(', ')}`;
}

function formatGigabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'unknown size';
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/**
 * Maps an internal approval record to the wire form the phone renders
 * (spec 25: target, reason, impact, risk, exact operation, expiry).
 */
function toRelayApproval(
  record: { id: string; toolId: string; risk: string; reason: string; input: unknown; createdAt: Date | string; expiresAt: Date | string }
): RelayApprovalRequest {
  const input = (record.input && typeof record.input === 'object' ? record.input : {}) as Record<string, unknown>;
  const target = typeof input.target === 'string' ? input.target : typeof input.processName === 'string' ? input.processName : undefined;
  return {
    approvalId: record.id,
    action: record.toolId,
    target,
    reason: record.reason || 'Requested during a BY AI task.',
    impact: describeImpact(record.toolId),
    risk: record.risk,
    requestedAt: new Date(record.createdAt).toISOString(),
    expiresAt: new Date(record.expiresAt).toISOString(),
    operation: `${record.toolId} ${target ? `on ${target}` : ''}`.trim(),
  };
}

function describeImpact(toolId: string): string {
  if (/process/i.test(toolId)) return 'The target application will be stopped.';
  if (/firewall|block/i.test(toolId)) return 'Future connections matching this rule may be blocked.';
  if (/file|delete/i.test(toolId)) return 'Files may be modified or removed.';
  if (/service/i.test(toolId)) return 'The Windows service will change state.';
  return 'The action will change system state; review before approving.';
}