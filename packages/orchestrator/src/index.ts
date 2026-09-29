export { TASK_CATEGORIES, TASK_TYPES, type TaskCategory, type TaskType } from './types';
export { detectModels, type DetectOptions, type DetectResult } from './detect';
export { decide, defaultPolicy, type DecideOptions, DEFAULT_POLICY } from './policy';
export { buildRegistry, stableId, displayNameOf, roleOf, familyOf, estimatedMemoryGB, speedClassOf } from './registry';
export { classifyRequest, attachmentKinds, type ClassifyInput } from './classify';
export { selectPlan, type SelectOptions } from './select';
export { evaluateResponse, type EvaluateOptions } from './evaluate';
export { OrchestratorEngine, type GenerateCall, type EngineRequest, type RunOptions, type InspectResult } from './engine';
export { ModelHealthService } from './health';
export { probeHardware, canLoadModel, resourceState, type LoadCheck } from './resources';
export { budgetContext, estimateTokens, buildPrompt, type ContextMessage, type ContextBudget } from './context';
export { composeResponse, type ComposeInput, type ComposedResponse } from './composer';
export { OllamaAdapter, type ModelAdapter, type AdapterGenerateOptions } from './adapters';
export { DEFAULT_SETTINGS, mergeSettings } from './settings';
export { KNOWN_FAMILIES, defaultCatalog, type CatalogEntry, type CatalogLookup, type ModelFamilySpec } from './catalog';
export type {
  AttachedFileInfo,
  ModelProfile,
  ModelRole,
  TaskComplexity,
  TaskProfile,
  PlanStep,
  ModelExecutionPlan,
  OrchestrationSettings,
  Confidence,
  EvaluationKind,
  Evaluation,
  GenerationResult,
  ExecutionAttempt,
  ResultStatus,
  OrchestratedResult,
  HardwareProfile,
  ResourceState,
  HealthRecord,
  ModelCapabilities,
  InstalledModel,
  DetectedModel,
  OrchestratorPolicy,
  OrchestratorDecision,
  ProvenanceStep,
  DecisionReason,
} from './types';