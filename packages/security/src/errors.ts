import { randomBytes } from 'crypto';
import { SecretRedactor } from './redact';

/**
 * BY AI user-facing error model.
 *
 * The normal interface NEVER shows developer stack traces. Every error that
 * crosses into the UI is a UserFacingError: a friendly sentence, an optional
 * safe details block for [VIEW DETAILS], and a diagnostic ID that ties the
 * user's screen to a full (server-side, secret-redacted) log entry.
 *
 * The details block is sanitized with the shared SecretRedactor and built from
 * an explicit allowlist of fields, so passwords, API keys, authorization
 * headers and sensitive filesystem paths can never leak into the UI.
 */

export type FriendlyErrorDomain =
  | 'CONNECTION'
  | 'DEVICE'
  | 'PAIRING'
  | 'APPROVAL'
  | 'VOICE'
  | 'KNOWLEDGE'
  | 'AI'
  | 'SECURITY'
  | 'FILES'
  | 'SYSTEM'
  | 'UNKNOWN';

export interface ErrorDetails {
  /** Stable machine code, e.g. RELAY_UNREACHABLE. */
  code: string;
  timestamp: string;
  /** Subsystem that produced the error, e.g. 'companion-relay'. */
  subsystem: string;
  /** Correlates with the server-side redacted log entry. */
  diagnosticId: string;
  /** Optional safe technical context (redacted, allowlisted keys only). */
  technical?: Record<string, string>;
}

export interface UserFacingError {
  /** One friendly sentence, no jargon, no secrets. */
  message: string;
  /** True when a [VIEW DETAILS] block is available. */
  hasDetails: boolean;
  details?: ErrorDetails;
}

/** Keys allowed into the technical details block — everything else is dropped. */
const TECHNICAL_KEY_ALLOWLIST = new Set([
  'host',
  'port',
  'deviceId',
  'claimId',
  'transferId',
  'commandId',
  'approvalId',
  'retries',
  'timeoutMs',
  'fileSize',
  'maxFileSize',
  'audioState',
  'voiceState',
  'sourceType',
  'httpStatus',
  'token',
]);

const FRIENDLY_BY_CODE: Record<string, string> = {
  RELAY_UNREACHABLE: 'BY AI couldn\'t connect to your phone right now.',
  RELAY_OFFLINE: 'Your phone companion service isn\'t running.',
  DEVICE_OFFLINE: 'Your device is currently offline.',
  DEVICE_REVOKED: 'That device no longer has access. Re-pair it to continue.',
  DEVICE_BLOCKED: 'That device is blocked from connecting.',
  PAIRING_EXPIRED: 'The pairing request timed out. Please start again.',
  PAIRING_REJECTED: 'The device request was rejected.',
  PAIRING_PENDING_CONFIRMATION: 'Your device needs approval before this action can continue.',
  CLAIM_NOT_FOUND: 'That pairing request is no longer active.',
  APPROVAL_EXPIRED: 'The approval request expired before it was answered.',
  APPROVAL_ALREADY_DECIDED: 'That approval was already handled.',
  APPROVAL_REQUIRED: 'Your device needs approval before this action can continue.',
  VOICE_UNAVAILABLE: 'Voice input is currently unavailable.',
  VOICE_PERMISSION_DENIED: 'Microphone access is turned off. Voice needs permission to work.',
  TTS_UNAVAILABLE: 'Spoken replies aren\'t available right now.',
  KNOWLEDGE_IMPORT_FAILED: 'Your knowledge source couldn\'t be processed.',
  KNOWLEDGE_EMPTY: 'That source didn\'t contain any readable text.',
  KNOWLEDGE_UNSUPPORTED: 'That file type isn\'t supported for learning yet.',
  AI_TIMEOUT: 'The request took too long. Please try again.',
  AI_UNAVAILABLE: 'The AI engine isn\'t responding right now.',
  FILE_TOO_LARGE: 'That file is too large to transfer.',
  TRANSFER_EXPIRED: 'The file transfer request expired.',
  TRANSFER_INTEGRITY: 'The received file didn\'t match its checksum and was discarded.',
  COMMAND_BLOCKED: 'That action isn\'t allowed by BY AI\'s safety policy.',
  COMMAND_UNAUTHORIZED: 'That device isn\'t authorized to perform that action.',
  CREDENTIAL_LOCKED: 'A stored credential couldn\'t be unlocked.',
  DEFAULT: 'BY AI couldn\'t complete that request.',
};

export class FriendlyError {
  /**
   * Build a user-facing error from anything thrown. Never includes stack
   * traces, raw exception text, or non-allowlisted context in the result.
   */
  static from(
    err: unknown,
    opts: { domain?: FriendlyErrorDomain; subsystem?: string; code?: string; technical?: Record<string, unknown> } = {}
  ): UserFacingError {
    const code = FriendlyError.codeOf(err, opts.code);
    const message = FRIENDLY_BY_CODE[code] ?? FRIENDLY_BY_CODE.DEFAULT;
    const safeTechnical: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.technical ?? {})) {
      if (!TECHNICAL_KEY_ALLOWLIST.has(k)) continue;
      const asString = String(v);
      if (asString.length > 200) continue;
      safeTechnical[k] = SecretRedactor.redactString(asString);
    }
    return {
      message,
      hasDetails: true,
      details: {
        code,
        timestamp: new Date().toISOString(),
        subsystem: SecretRedactor.redactString(String(opts.subsystem ?? opts.domain ?? 'unknown')),
        diagnosticId: `diag_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`,
        technical: Object.keys(safeTechnical).length > 0 ? safeTechnical : undefined,
      },
    };
  }

  /** Derive a stable machine code from an error without leaking its text. */
  static codeOf(err: unknown, explicit?: string): string {
    if (explicit) return explicit;
    if (err && typeof err === 'object') {
      const anyErr = err as { code?: unknown; name?: unknown };
      if (typeof anyErr.code === 'string' && /^[A-Z0-9_]{3,40}$/.test(anyErr.code)) return anyErr.code;
    }
    return 'INTERNAL_ERROR';
  }

  /** Format for the [VIEW DETAILS] panel: safe lines only. */
  static formatDetails(details: ErrorDetails): string[] {
    const lines = [
      `Error code: ${details.code}`,
      `Time: ${details.timestamp}`,
      `Subsystem: ${details.subsystem}`,
      `Diagnostic ID: ${details.diagnosticId}`,
    ];
    for (const [k, v] of Object.entries(details.technical ?? {})) {
      lines.push(`${k}: ${v}`);
    }
    return lines;
  }
}
