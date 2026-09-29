export { BYAIRuntime } from './runtime';
export type { BYAIConfig } from './config';
export { loadConfig, safeConfigSummary, redactConfig } from './config';

// Phase 9: local AI (Ollama) management surface.
export type {
  LocalModelStatus,
  InstalledModel,
  PullProgress,
  DownloadProgress,
  CatalogEntry,
  LocalRuntimeOwner,
  PullModelResult,
} from '@by-ai-lab/localai';
export { LocalModelManager, MODEL_CATALOG, DEFAULT_MODEL as DEFAULT_LOCAL_MODEL } from '@by-ai-lab/localai';
export { RuntimeLogger } from './logging';
export { StateStore } from './state';
export { ConversationStore, MAX_CONVERSATIONS, MAX_MESSAGES } from './conversation-store';
export type {
  ConversationRecord,
  ConversationSummary,
  ConversationMessage,
  ConversationAttachment,
  AppendMessageInput,
  MessageRole,
} from './conversation-store';
export { DatabaseManager, describeStatus } from './database';
export type { DatabaseStatus } from './database';
export { ControlledTerminal, TerminalCommandError } from './terminal';
export type { TerminalRequest, TerminalResult, TerminalDecision } from './terminal';
export { DeviceManager, DeviceError } from './device-manager';
export type { DeviceRecord, PairDeviceInput } from './device-manager';
export { ProjectManager, ProjectError } from './project-manager';
export type { ProjectInfo, ProjectTemplate } from './project-manager';
export { DevServerManager, detectPortUsage, isPortListening, PortConflictError } from './dev-server';
export type { DevServerRecord, PortOccupant } from './dev-server';
export { SecurityService } from './security-service';
export type {
  SecurityScanResult,
  SecurityAlert,
  FirewallProfileInfo,
  ProcessInfo,
  ConnectionInfo,
} from './security-service';
export { Scheduler, SchedulerError } from './scheduler';
export type { SchedulerJob } from './scheduler';
export { Doctor } from './doctor';
export type { DoctorCheck } from './doctor';
export { buildStatusReport, component } from './status';
export type { RuntimeStatusReport, StatusComponent, ComponentState } from './status';

// Phase 8: local PC control.
export { SystemServices, PowerShellService, parseCsv } from './system';
export type { SystemServicesOptions } from './system';
export type {
  OsInfo,
  ProcessRecord,
  ServiceRecord,
  ServiceActionResult,
  DiskInfo,
  CpuInfo,
  MemoryInfo,
  NetworkInterfaceInfo,
  NetworkConnection,
  ListeningPort,
  PingResult,
  EnvVarView,
  EnvironmentInfo,
  WindowsFirewallProfile,
  WindowsSecurityInfo,
} from './system';

// Phase 8: audit trail.
export { ActivityAuditLog } from './audit';
export type { AuditEntry, AuditResult, AuditApproval, AuditLogPersistence } from './audit';

// Phase 8: authorized devices + remote control.
export {
  DeviceRegistry,
  DeviceRegistryError,
  normalizeCapabilities,
  RiskAssessment,
  LocalDeviceConnector,
  RemoteCommandService,
  RemoteFileService,
  RemoteAssistManager,
} from './device';
export {
  DEVICE_CAPABILITIES,
  SENSITIVE_CAPABILITIES,
  CONTROL_CAPABILITIES,
  DEFAULT_AUTHORIZED_CAPABILITIES,
} from './device/device-types';
export type {
  DeviceRecordV2,
  DeviceState,
  DeviceCapability,
  DeviceKind,
  NetworkEnvironment,
} from './device/device-types';
export type {
  DeviceRegistryOptions,
  AuthorizeOptions,
} from './device/device-registry';
export type {
  DeviceConnector,
  DeviceConnectorMap,
  DeviceHealth,
  RemoteExecRequest,
  RemoteExecResult,
  RemoteFileEntry,
  RemoteFileContent,
  RemoteFileWriteResult,
  ConnectorAction,
} from './device/connector';
export type {
  RemoteCommandOutcome,
  RemoteFileOutcome,
  DecisionMaker,
} from './device/remote-services';
export type { RemoteAssistSession, AssistSessionState } from './device/remote-assist';
export type { RiskDecision, ActionRisk, RiskDomain } from './device/risk';