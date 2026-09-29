/**
 * BY AI Remote Protocol (version 1).
 *
 * The single wire contract between the phone companion, the BY AI relay and
 * the BY AI desktop. Both sides speak ONLY this protocol: unknown message
 * types are rejected, every message carries its protocol version, and a
 * version mismatch is a hard error (never "best effort").
 *
 * Design rules:
 *   - The relay NEVER executes anything; it routes authenticated messages.
 *   - Nothing secret is ever inside a notification payload.
 *   - Every message is small, explicit and validated before use.
 */

export const PROTOCOL_VERSION = 1;

export const RELAY_API_PREFIX = '/api/v1';

/** The two device roles. A desktop runs BY AI; a phone controls it remotely. */
export type DeviceRole = 'PHONE' | 'DESKTOP';

/** Connection states, honest ones only (spec 82: never fake ONLINE). */
export type ConnectionState = 'CONNECTED' | 'CONNECTING' | 'OFFLINE' | 'AUTHENTICATION_ERROR';

export interface DeviceIdentity {
  deviceId: string;
  role: DeviceRole;
  name: string;
  platform: string;
}

/**
 * A phone asking to pair, surfaced to the desktop for confirmation (spec:
 * pairing completes only after the DESKTOP user approves the request).
 * The claimId is an opaque correlation id — never a secret.
 */
export interface PairingClaimRequestView {
  claimId: string;
  name: string;
  platform: string;
  requestedAt: string;
  expiresAt: string;
}

/** Messages PHONE -> RELAY. */
export type PhoneToRelay =
  | { v: 1; type: 'HELLO'; deviceId: string; role: 'PHONE'; name: string; platform: string; token: string }
  | { v: 1; type: 'SUBSCRIBE' }
  | { v: 1; type: 'COMMAND_REQUEST'; commandId: string; targetDeviceId: string; command: string; parameters: Record<string, unknown> }
  | { v: 1; type: 'APPROVAL_DECISION'; approvalId: string; decision: 'APPROVE' | 'REJECT' }
  | { v: 1; type: 'CHAT_MESSAGE'; messageId: string; text: string }
  | { v: 1; type: 'NOTIFICATIONS_ACK'; ids: string[] }
  | { v: 1; type: 'SYNC_REQUEST' }
  | { v: 1; type: 'FILE_TRANSFER_DECIDE'; transferId: string; decision: 'APPROVE' | 'REJECT' }
  | { v: 1; type: 'PING' };

/** Messages DESKTOP -> RELAY. */
export type DesktopToRelay =
  | { v: 1; type: 'HELLO'; deviceId: string; role: 'DESKTOP'; name: string; platform: string; token: string }
  | { v: 1; type: 'HEARTBEAT'; statusSummary?: DesktopStatusSummary }
  | { v: 1; type: 'NOTIFICATION_PUBLISH'; notification: RelayNotification }
  | { v: 1; type: 'APPROVAL_PUBLISH'; approvals: RelayApprovalRequest[] }
  | { v: 1; type: 'COMMAND_RESULT'; commandId: string; status: RemoteCommandStatus; result?: unknown; error?: string }
  | { v: 1; type: 'CHAT_RESULT'; messageId: string; text: string; error?: string }
  | { v: 1; type: 'PAIRING_CREATE' }
  | { v: 1; type: 'PAIRING_DECIDE'; claimId: string; decision: 'APPROVE' | 'REJECT' }
  | { v: 1; type: 'DEVICE_REVOKE'; deviceId: string }
  | { v: 1; type: 'FILE_TRANSFER_OFFER'; toDeviceId: string; filename: string; size: number; sha256: string }
  | { v: 1; type: 'FILE_TRANSFER_CHUNK'; transferId: string; seq: number; dataB64: string }
  | { v: 1; type: 'FILE_TRANSFER_COMPLETE'; transferId: string }
  | { v: 1; type: 'FILE_TRANSFER_CANCEL'; transferId: string }
  | { v: 1; type: 'BYE' }
  | { v: 1; type: 'PING' };

/** Messages RELAY -> either device. */
export type RelayToClient =
  | { v: 1; type: 'WELCOME'; deviceId: string; protocolVersion: number; desktopOnline: boolean; desktopLastSeenAt?: string; environment: 'DEVELOPMENT' | 'PRODUCTION' }
  | { v: 1; type: 'DESKTOP_STATUS'; online: boolean; lastSeenAt?: string; statusSummary?: DesktopStatusSummary }
  | { v: 1; type: 'COMMAND_ACCEPTED'; commandId: string; status: RemoteCommandStatus }
  | { v: 1; type: 'COMMAND_REJECTED'; commandId: string; reason: string }
  | { v: 1; type: 'COMMAND_UPDATE'; commandId: string; status: RemoteCommandStatus; result?: unknown; error?: string }
  | { v: 1; type: 'APPROVAL_REQUEST'; approval: RelayApprovalRequest }
  | { v: 1; type: 'APPROVAL_DECISION'; approvalId: string; decision: 'APPROVE' | 'REJECT' }
  | { v: 1; type: 'APPROVAL_RESULT'; approvalId: string; decision: 'APPROVE' | 'REJECT'; delivered: boolean }
  | { v: 1; type: 'NOTIFICATION'; notification: RelayNotification }
  | { v: 1; type: 'COMMAND_INCOMING'; command: RelayCommandRequest }
  | { v: 1; type: 'CHAT_INCOMING'; messageId: string; fromDeviceName: string; text: string }
  | { v: 1; type: 'CHAT_RESULT'; messageId: string; text: string; error?: string }
  | { v: 1; type: 'DEVICE_PAIRED'; deviceId: string; name: string; platform: string }
  | { v: 1; type: 'PAIRING_CREATED'; code: string; expiresAt: string; relayBaseUrl: string }
  | { v: 1; type: 'PAIRING_REQUEST'; request: PairingClaimRequestView }
  | { v: 1; type: 'PAIRING_RESULT'; claimId: string; approved: boolean; name: string }
  | { v: 1; type: 'SYNC_RESPONSE'; desktopOnline: boolean; desktopLastSeenAt?: string; statusSummary?: DesktopStatusSummary; notifications: RelayNotification[]; pendingApprovals: RelayApprovalRequest[] }
  | { v: 1; type: 'FILE_TRANSFER_REQUEST'; transfer: FileTransferRequestView }
  | { v: 1; type: 'FILE_TRANSFER_RESULT'; transferId: string; status: string; reason?: string }
  | { v: 1; type: 'FILE_TRANSFER_PROGRESS'; transferId: string; bytesReceived: number; size: number }
  | { v: 1; type: 'FILE_TRANSFER_DATA'; transferId: string; seq: number; dataB64: string }
  | { v: 1; type: 'PONG' }
  | { v: 1; type: 'ACK'; forType: string }
  | { v: 1; type: 'ERROR'; code: string; message: string };

/** Metadata view of a file transfer — safe to render; never contains data. */
export interface FileTransferRequestView {
  transferId: string;
  fromDeviceId: string;
  fromDeviceName?: string;
  toDeviceId: string;
  filename: string;
  size: number;
  sha256: string;
  createdAt: string;
  expiresAt: string;
  status: string;
  reason?: string;
  bytesReceived: number;
}

/** A command as delivered to the desktop. The desktop still applies its own
 * permissions, risk classification and approvals before executing anything. */
export interface RelayCommandRequest {
  commandId: string;
  fromDeviceId: string;
  fromDeviceName: string;
  command: string;
  parameters: Record<string, unknown>;
  createdAt: string;
}

/** Compact, honest status snapshot the phone renders on its home screen. */
export interface DesktopStatusSummary {
  aiState: 'READY' | 'OFFLINE' | 'DEGRADED';
  aiModel?: string;
  ollamaState: 'READY' | 'OFFLINE';
  securityState: 'MONITORING' | 'OFF' | 'DEGRADED';
  voiceState: 'READY' | 'OFF';
  wakeState: 'ACTIVE' | 'INACTIVE';
  pendingApprovals: number;
  alertCounts: { high: number; medium: number; low: number; info: number };
  /** Commands the phone may queue while the desktop is offline (spec 36). */
  readOnlyCommands?: string[];
}

/** Remote command lifecycle (spec 27). */
export type RemoteCommandStatus =
  | 'QUEUED'
  | 'SENT'
  | 'RECEIVED'
  | 'WAITING_FOR_APPROVAL'
  | 'APPROVED'
  | 'REJECTED'
  | 'EXECUTING'
  | 'COMPLETED'
  | 'FAILED'
  | 'EXPIRED';

export interface RelayNotification {
  id: string;
  type: NotificationType;
  severity: NotificationSeverity;
  title: string;
  body: string;
  createdAt: string;
  deviceName: string;
  /** True when lock screens should hide the body (spec 107). */
  sensitive: boolean;
  /** Short, secret-free summary shown on lock screens when sensitive. */
  privacySummary?: string;
  relatedAlertId?: string;
  relatedInvestigationId?: string;
  relatedCommandId?: string;
  deepLink?: string;
  groupKey?: string;
  groupCount?: number;
}

export interface RelayApprovalRequest {
  approvalId: string;
  action: string;
  target?: string;
  reason: string;
  impact: string;
  risk: string;
  requestedAt: string;
  expiresAt: string;
  /** Exact operation the desktop will run — shown verbatim on the phone. */
  operation: string;
}

// ---------------------------------------------------------------------------
// Notification taxonomy (spec 9) and severities (spec 10).
// ---------------------------------------------------------------------------

export const NOTIFICATION_TYPES = [
  'SECURITY_ALERT',
  'PC_OFFLINE',
  'PC_ONLINE',
  'AI_ERROR',
  'OLLAMA_ERROR',
  'MODEL_ERROR',
  'DISK_WARNING',
  'SYSTEM_WARNING',
  'SECURITY_BASELINE',
  'INVESTIGATION_COMPLETE',
  'APPROVAL_REQUIRED',
  'REMOTE_ACTION_RESULT',
  'DEVICE_PAIRING',
  'BACKUP_RESULT',
  'UPDATE_AVAILABLE',
  'VOICE_ERROR',
  'CUSTOM_ALERT',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export type NotificationSeverity = 'INFO' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export function isNotificationType(value: unknown): value is NotificationType {
  return typeof value === 'string' && (NOTIFICATION_TYPES as readonly string[]).includes(value);
}

export function isNotificationSeverity(value: unknown): value is NotificationSeverity {
  return value === 'INFO' || value === 'LOW' || value === 'MEDIUM' || value === 'HIGH' || value === 'CRITICAL';
}

// ---------------------------------------------------------------------------
// Validation. Every inbound message passes one of these before use.
// ---------------------------------------------------------------------------

export type AnyWire = PhoneToRelay | DesktopToRelay | RelayToClient;

export interface ValidationLimits {
  maxTextLength: number;
  maxArrayLength: number;
  /** Base64 ceiling for one file-transfer chunk (64 KiB raw ≈ 87 KiB b64). */
  maxChunkB64Length: number;
  /** Hard file-size ceiling accepted by validation (manager enforces its own). */
  maxFileSizeBytes: number;
}

export const DEFAULT_VALIDATION_LIMITS: ValidationLimits = {
  maxTextLength: 8_000,
  maxArrayLength: 100,
  maxChunkB64Length: 90_000,
  maxFileSizeBytes: 25 * 1024 * 1024,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined;
}

function obj(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

/**
 * Validates an inbound phone or desktop message. Returns the typed message or
 * undefined when the shape is wrong. Never throws — wrong input is rejected,
 * not crashed on.
 */
export function validateClientMessage(
  raw: unknown,
  limits: ValidationLimits = DEFAULT_VALIDATION_LIMITS
): { message: PhoneToRelay | DesktopToRelay } | { error: string } {
  const record = obj(raw);
  if (!record) return { error: 'message must be a JSON object' };
  if (record.v !== PROTOCOL_VERSION) return { error: `unsupported protocol version (expected ${PROTOCOL_VERSION})` };
  const type = str(record.type, 40);
  if (!type) return { error: 'missing or invalid type' };

  const token = str(record.token, 200);
  const deviceId = str(record.deviceId, 100);
  const name = str(record.name, 100);
  const platform = str(record.platform, 60);
  const commandId = str(record.commandId, 100);
  const messageId = str(record.messageId, 100);
  const approvalId = str(record.approvalId, 100);

  switch (type) {
    case 'HELLO': {
      if (!deviceId || !token || !name || !platform) return { error: 'HELLO requires deviceId, token, name and platform' };
      if (record.role !== 'PHONE' && record.role !== 'DESKTOP') return { error: 'HELLO role must be PHONE or DESKTOP' };
      return {
        message: {
          v: 1,
          type: 'HELLO',
          deviceId,
          role: record.role as DeviceRole,
          name,
          platform,
          token,
        },
      };
    }
    case 'SUBSCRIBE':
      return { message: { v: 1, type: 'SUBSCRIBE' } };
    case 'PAIRING_CREATE':
      return { message: { v: 1, type: 'PAIRING_CREATE' } };
    case 'PAIRING_DECIDE': {
      const claimId = str(record.claimId, 100);
      if (!claimId) return { error: 'PAIRING_DECIDE requires claimId' };
      if (record.decision !== 'APPROVE' && record.decision !== 'REJECT') return { error: 'decision must be APPROVE or REJECT' };
      return { message: { v: 1, type: 'PAIRING_DECIDE', claimId, decision: record.decision as 'APPROVE' | 'REJECT' } };
    }
    case 'DEVICE_REVOKE': {
      if (!deviceId) return { error: 'DEVICE_REVOKE requires deviceId' };
      return { message: { v: 1, type: 'DEVICE_REVOKE', deviceId } };
    }
    case 'FILE_TRANSFER_OFFER': {
      const toDevice = str(record.toDeviceId, 100);
      const filename = str(record.filename, 200);
      const sha256 = str(record.sha256, 64);
      const size = record.size;
      if (!toDevice || !filename || !sha256) return { error: 'FILE_TRANSFER_OFFER requires toDeviceId, filename and sha256' };
      if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0 || size > limits.maxFileSizeBytes) {
        return { error: `FILE_TRANSFER_OFFER requires a positive integer size (max ${limits.maxFileSizeBytes})` };
      }
      if (!/^[a-f0-9]{64}$/.test(sha256)) return { error: 'sha256 must be lowercase hex SHA-256' };
      return { message: { v: 1, type: 'FILE_TRANSFER_OFFER', toDeviceId: toDevice, filename, size, sha256 } };
    }
    case 'FILE_TRANSFER_CHUNK': {
      const tid = str(record.transferId, 100);
      if (!tid) return { error: 'FILE_TRANSFER_CHUNK requires transferId' };
      if (typeof record.seq !== 'number' || !Number.isInteger(record.seq) || record.seq < 0) return { error: 'seq must be a non-negative integer' };
      const data = str(record.dataB64, limits.maxChunkB64Length);
      if (!data || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return { error: 'dataB64 must be base64' };
      return { message: { v: 1, type: 'FILE_TRANSFER_CHUNK', transferId: tid, seq: record.seq, dataB64: data } };
    }
    case 'FILE_TRANSFER_COMPLETE': {
      const tid = str(record.transferId, 100);
      if (!tid) return { error: 'FILE_TRANSFER_COMPLETE requires transferId' };
      return { message: { v: 1, type: 'FILE_TRANSFER_COMPLETE', transferId: tid } };
    }
    case 'FILE_TRANSFER_CANCEL': {
      const tid = str(record.transferId, 100);
      if (!tid) return { error: 'FILE_TRANSFER_CANCEL requires transferId' };
      return { message: { v: 1, type: 'FILE_TRANSFER_CANCEL', transferId: tid } };
    }
    case 'PING':
      return { message: { v: 1, type: 'PING' } };
    case 'BYE':
      return { message: { v: 1, type: 'BYE' } };
    case 'SYNC_REQUEST':
      return { message: { v: 1, type: 'SYNC_REQUEST' } };
    case 'FILE_TRANSFER_DECIDE': {
      const tid = str(record.transferId, 100);
      if (!tid) return { error: 'FILE_TRANSFER_DECIDE requires transferId' };
      if (record.decision !== 'APPROVE' && record.decision !== 'REJECT') return { error: 'decision must be APPROVE or REJECT' };
      return { message: { v: 1, type: 'FILE_TRANSFER_DECIDE', transferId: tid, decision: record.decision } };
    }
    case 'COMMAND_REQUEST': {
      if (!commandId) return { error: 'COMMAND_REQUEST requires commandId' };
      const target = str(record.targetDeviceId, 100);
      const command = str(record.command, 200);
      const parameters = obj(record.parameters);
      if (!target || !command || !parameters) return { error: 'COMMAND_REQUEST requires targetDeviceId, command and parameters' };
      if (JSON.stringify(parameters).length > limits.maxTextLength) return { error: 'parameters too large' };
      return { message: { v: 1, type: 'COMMAND_REQUEST', commandId, targetDeviceId: target, command, parameters } };
    }
    case 'APPROVAL_DECISION': {
      if (!approvalId) return { error: 'APPROVAL_DECISION requires approvalId' };
      if (record.decision !== 'APPROVE' && record.decision !== 'REJECT') return { error: 'decision must be APPROVE or REJECT' };
      return { message: { v: 1, type: 'APPROVAL_DECISION', approvalId, decision: record.decision } };
    }
    case 'CHAT_MESSAGE': {
      if (!messageId) return { error: 'CHAT_MESSAGE requires messageId' };
      const text = typeof record.text === 'string' ? record.text.trim() : '';
      if (!text || text.length > limits.maxTextLength) return { error: `CHAT_MESSAGE text must be 1..${limits.maxTextLength} chars` };
      return { message: { v: 1, type: 'CHAT_MESSAGE', messageId, text } };
    }
    case 'NOTIFICATIONS_ACK': {
      const ids = record.ids;
      if (!Array.isArray(ids) || ids.length === 0 || ids.length > limits.maxArrayLength) return { error: 'NOTIFICATIONS_ACK requires 1..100 ids' };
      if (!ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 100)) return { error: 'invalid notification ids' };
      return { message: { v: 1, type: 'NOTIFICATIONS_ACK', ids: ids as string[] } };
    }
    case 'HEARTBEAT': {
      const summary = obj(record.statusSummary);
      return { message: { v: 1, type: 'HEARTBEAT', statusSummary: summary as DesktopStatusSummary | undefined } };
    }
    case 'NOTIFICATION_PUBLISH': {
      const notification = obj(record.notification);
      if (!notification) return { error: 'NOTIFICATION_PUBLISH requires notification' };
      const id = str(notification.id, 100);
      const title = str(notification.title, 200);
      const body = str(notification.body, 2_000);
      const createdAt = str(notification.createdAt, 40);
      const deviceName = str(notification.deviceName, 100);
      if (!id || !title || !body || !createdAt || !deviceName) {
        return { error: 'notification requires id, title, body, createdAt, deviceName' };
      }
      if (!isNotificationType(notification.type)) return { error: 'invalid notification type' };
      if (!isNotificationSeverity(notification.severity)) return { error: 'invalid notification severity' };
      return {
        message: { v: 1, type: 'NOTIFICATION_PUBLISH', notification: notification as unknown as RelayNotification },
      };
    }
    case 'APPROVAL_PUBLISH': {
      // The desktop publishes its FULL pending-approval snapshot each time it
      // changes, so the relay never holds stale approvals.
      const approvals = record.approvals;
      if (!Array.isArray(approvals) || approvals.length > 50) return { error: 'APPROVAL_PUBLISH requires approvals (max 50)' };
      const parsed: RelayApprovalRequest[] = [];
      for (const approval of approvals) {
        const a = obj(approval);
        if (!a) return { error: 'each approval must be an object' };
        const id = str(a.approvalId, 100);
        const action = str(a.action, 200);
        const reason = str(a.reason, 500);
        const impact = str(a.impact, 500);
        const risk = str(a.risk, 40);
        const requestedAt = str(a.requestedAt, 40);
        const expiresAt = str(a.expiresAt, 40);
        const operation = str(a.operation, 500);
        if (!id || !action || !reason || !impact || !risk || !requestedAt || !expiresAt || !operation) {
          return { error: 'approval requires approvalId, action, reason, impact, risk, requestedAt, expiresAt, operation' };
        }
        parsed.push({ approvalId: id, action, target: str(a.target, 200), reason, impact, risk, requestedAt, expiresAt, operation });
      }
      return { message: { v: 1, type: 'APPROVAL_PUBLISH', approvals: parsed } };
    }
    case 'COMMAND_RESULT': {
      if (!commandId) return { error: 'COMMAND_RESULT requires commandId' };
      const status = str(record.status, 30);
      if (!status) return { error: 'COMMAND_RESULT requires status' };
      return {
        message: {
          v: 1,
          type: 'COMMAND_RESULT',
          commandId,
          status: status as RemoteCommandStatus,
          result: record.result,
          error: str(record.error, 1_000),
        },
      };
    }
    case 'CHAT_RESULT': {
      if (!messageId) return { error: 'CHAT_RESULT requires messageId' };
      const text = typeof record.text === 'string' ? record.text.slice(0, limits.maxTextLength) : '';
      return { message: { v: 1, type: 'CHAT_RESULT', messageId, text, error: str(record.error, 1_000) } };
    }
    default:
      return { error: `unknown message type: ${type}` };
  }
}
