/**
 * Task categories mirror the router's `RequestCategory` so a request classified
 * by the router can be handed to the orchestrator unchanged.
 */
export type TaskCategory =
  | 'NORMAL_AI'
  | 'VOICE'
  | 'CODE'
  | 'KNOWLEDGE'
  | 'WEB_RESEARCH'
  | 'SECURITY'
  | 'DEVICE'
  | 'REMOTE_ACTION'
  | 'FILE_OPERATION'
  | 'PROJECT'
  | 'COMPLEX_AGENT'
  | 'FAST_LOCAL';

export const TASK_CATEGORIES: TaskCategory[] = [
  'NORMAL_AI',
  'VOICE',
  'CODE',
  'KNOWLEDGE',
  'WEB_RESEARCH',
  'SECURITY',
  'DEVICE',
  'REMOTE_ACTION',
  'FILE_OPERATION',
  'PROJECT',
  'COMPLEX_AGENT',
  'FAST_LOCAL',
];

export interface ModelCapabilities {
  vision: boolean;
  embeddings: boolean;
  /** Honest 'unknown' when the source did not report one. */
  contextWindow?: number;
}

/** One model the runtime can actually see (installed, configured or probed). */
export interface InstalledModel {
  name: string;
  sizeBytes?: number;
  parameterSize?: string;
  capabilities: ModelCapabilities;
}

export interface DetectedModel extends InstalledModel {
  /** Only models the probe could actually reach are eligible. */
  reachable: boolean;
  source: 'ollama' | 'configured';
  detail?: string;
}

export interface OrchestratorPolicy {
  /** Bumps whenever the rules change; recorded in every decision. */
  version: number;
  /**
   * Preferred model name per task category. A preference ONLY applies when the
   * model is installed AND reachable — otherwise it is skipped, never assumed.
   */
  categoryDefaults: Partial<Record<TaskCategory, string>>;
  /** Models that may never be auto-selected, regardless of availability. */
  forbidden: string[];
  /** When set, only these models are eligible. */
  allowlist?: string[];
}

export interface ProvenanceStep {
  step: string;
  detail: string;
}

export type DecisionReason =
  | 'category-preference'
  | 'selected-model'
  | 'first-available'
  | 'none-available';

export interface OrchestratorDecision {
  requestText: string;
  category: TaskCategory;
  /** null means "no usable model" — callers must report an honest problem. */
  chosen: string | null;
  reason: DecisionReason;
  modelSource: 'ollama' | 'configured' | 'none';
  /** The models that survived every filter (reachable, not forbidden). */
  eligible: string[];
  provenance: ProvenanceStep[];
  policyVersion: number;
}

// ---------------------------------------------------------------------------
// Phase 74 (full): one multi-model orchestration system.
// Everything below is pure data + pure logic. I/O (generation, probes,
// hardware reads) is injected so the package stays testable and portable.
// ---------------------------------------------------------------------------

/** A model's job inside a plan. Not shown to normal users. */
export type ModelRole =
  | 'PRIMARY'
  | 'SPECIALIST'
  | 'REVIEWER'
  | 'FALLBACK'
  | 'VISION'
  | 'CODER'
  | 'REASONER'
  | 'EMBEDDER'
  | 'SUMMARIZER';

/** What the request actually needs, independent of what is installed. */
export type TaskType =
  | 'GENERAL_CHAT'
  | 'QUESTION_ANSWERING'
  | 'REASONING'
  | 'MATH'
  | 'CODING'
  | 'CODE_REVIEW'
  | 'DEBUGGING'
  | 'IMAGE_ANALYSIS'
  | 'DOCUMENT_ANALYSIS'
  | 'PDF_ANALYSIS'
  | 'OCR'
  | 'KNOWLEDGE_SEARCH'
  | 'SUMMARIZATION'
  | 'TRANSLATION'
  | 'WRITING'
  | 'PLANNING'
  | 'SECURITY_ANALYSIS'
  | 'PROJECT_TASK'
  | 'DEVICE_TASK'
  | 'VOICE'
  | 'LOCAL_COMMAND'
  | 'EMBEDDING'
  | 'CLASSIFICATION';

export const TASK_TYPES: TaskType[] = [
  'GENERAL_CHAT', 'QUESTION_ANSWERING', 'REASONING', 'MATH', 'CODING', 'CODE_REVIEW',
  'DEBUGGING', 'IMAGE_ANALYSIS', 'DOCUMENT_ANALYSIS', 'PDF_ANALYSIS', 'OCR',
  'KNOWLEDGE_SEARCH', 'SUMMARIZATION', 'TRANSLATION', 'WRITING', 'PLANNING',
  'SECURITY_ANALYSIS', 'PROJECT_TASK', 'DEVICE_TASK', 'VOICE', 'LOCAL_COMMAND',
  'EMBEDDING', 'CLASSIFICATION',
];

export type TaskComplexity = 'LOW' | 'MEDIUM' | 'HIGH';

/** Everything the selector needs to know about one request. */
export interface TaskProfile {
  taskType: TaskType;
  category: TaskCategory;
  complexity: TaskComplexity;
  requiresVision: boolean;
  requiresCoding: boolean;
  requiresReasoning: boolean;
  requiresEmbeddings: boolean;
  requiresKnowledge: boolean;
  requiresTools: boolean;
  expectedOutputLength: 'short' | 'medium' | 'long';
  urgency: boolean;
  userFiles: string[];
  conversationContext: string[];
  requestText: string;
  localOnly?: boolean;
}

export interface AttachedFileInfo {
  name: string;
  kind: string;
}

/**
 * One model slot in a plan. `role` explains WHY it is there (diagnostics only);
 * `requiredCapabilities` must all be true on the chosen model.
 */
export interface PlanStep {
  model: string;
  role: Exclude<ModelRole, 'EMBEDDER' | 'SUMMARIZER'>;
  requiredCapabilities: Array<'vision' | 'coding' | 'reasoning' | 'embeddings'>;
}

export interface ModelExecutionPlan {
  taskType: TaskType;
  steps: PlanStep[];
  needsEmbedding: boolean;
  embeddingModel?: string;
  /** Honest explanation when no usable plan exists, e.g. the vision gap. */
  noneReason?: string;
  deEscalated: boolean;
}

export interface OrchestrationSettings {
  /** Automatic model selection (default: on). */
  autoSelect: boolean;
  /** FAST / BALANCED / QUALITY — tilts which general model wins. */
  speedPreference: 'fast' | 'balanced' | 'quality';
  /** Hard cap in GB; the selector avoids models estimated above it. */
  maxMemoryGB?: number;
  /** Automatic downloads are OFF by default — installing is always explicit. */
  allowAutoInstall: boolean;
  allowFallback: boolean;
  allowVerification: boolean;
  keepPreferredWarm: boolean;
  useVision: boolean;
  useReasoning: boolean;
  /** Local models only, always. Remote providers require explicit config. */
  localOnly: boolean;
  maxAttempts: number;
  deadlineMs: number;
}

export type Confidence = 'HIGH' | 'MEDIUM' | 'LOW' | 'FAILED';

export type EvaluationKind =
  | 'good'
  | 'empty'
  | 'too-short'
  | 'unsupported'
  | 'refused'
  | 'timeout'
  | 'context-overflow'
  | 'tool-failure'
  | 'incomplete'
  | 'hallucinated-file';

export interface Evaluation {
  confidence: Confidence;
  kind: EvaluationKind;
  detail: string;
}

/** What a generation actually returned, plus honest timing. */
export interface GenerationResult {
  model: string;
  text: string;
  timeMs: number;
  firstTokenMs?: number;
  cancelled?: boolean;
  timedOut?: boolean;
  error?: string;
}

export interface ExecutionAttempt {
  model: string;
  role: string;
  evaluation: Evaluation;
  timeMs: number;
  text: string;
}

export type ResultStatus = 'success' | 'none' | 'local' | 'failed';

export interface OrchestratedResult {
  requestText: string;
  status: ResultStatus;
  /** null when status is 'none' (no model could honestly be used) or 'local'. */
  answer: string | null;
  usedModels: string[];
  finalConfidence: Confidence | null;
  attempts: ExecutionAttempt[];
  plan: ModelExecutionPlan | null;
  /** Shown only in Advanced Diagnostics. */
  provenance: ProvenanceStep[];
  /** For 'none': what the user should see, e.g. the vision gap. */
  userNotice?: string;
  deEscalated: boolean;
}

/** Registry + runtime stats view (the "AI MODELS" manager). */
export interface ModelProfile {
  id: string;
  displayName: string;
  provider: 'ollama' | 'configured';
  local: boolean;
  endpoint?: string;
  modelName: string;
  capabilities: ModelCapabilities;
  contextLength?: number;
  estimatedMemoryGB?: number;
  speedClass: 'fast' | 'medium' | 'slow';
  reasoningClass: boolean;
  vision: boolean;
  coding: boolean;
  embeddings: boolean;
  toolCalling: boolean;
  streaming: boolean;
  available: boolean;
  installed: boolean;
  loaded: boolean;
  health: 'unknown' | 'healthy' | 'degraded' | 'failed';
  priority: number;
  fallbackOrder: string[];
  minimumRequirements: { minRAMGB: number };
  lastUsed?: number;
  lastHealthCheck?: number;
  failureCount: number;
  successCount: number;
  role: ModelRole | 'GENERAL';
  /** The probe's verdict, for Advanced Diagnostics. */
  reachable: boolean;
  detail?: string;
}

export interface HardwareProfile {
  os: string;
  cpu: string;
  cpus: number;
  ramGB: number;
  gpu?: string;
  vramGB?: number;
  diskFreeGB?: number;
  /** RAM in use, 0..1 — 0 when not measurable. */
  ramUsedRatio: number;
}

export interface ResourceState {
  totalRAMGB: number;
  freeRAMGB: number | null;
  ramUsedRatio: number;
  usableRAMGB: number | null;
  activeLoadGB: number;
  modelCount: number;
  warning?: string;
}

export interface HealthRecord {
  model: string;
  reachable: boolean;
  lastChecked?: number;
  responding: boolean;
  failed: boolean;
  failureCount: number;
  successCount: number;
  averageLatencyMs: number | null;
  lastSuccess?: number;
  lastFailure?: number;
  loaded: boolean;
}