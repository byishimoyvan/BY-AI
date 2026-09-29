import {
  NotificationSeverity,
  NotificationType,
  RelayNotification,
} from './protocol';

/**
 * Notification policy, grouping and retention (spec 10, 11, 50, 51, 52, 55,
 * 99, 106).
 *
 * Principles:
 *   - Do not spam: harmless events never become push notifications, and
 *     repeated related events are GROUPED into one notification that keeps a
 *     real count (evidence is preserved, not hidden).
 *   - Critical always notifies, even in quiet hours, unless the user turned
 *     that off explicitly — settings are never silently overridden.
 *   - Nothing secret goes into a notification payload.
 */

export interface NotificationPolicy {
  bySeverity: Record<NotificationSeverity, boolean>;
  byType: Partial<Record<NotificationType, boolean>>;
  /** CRITICAL can bypass quiet hours when true. */
  criticalDuringQuietHours: boolean;
  /** APPROVAL_REQUIRED can bypass quiet hours when true. */
  approvalsDuringQuietHours: boolean;
  quietHours?: { startMinuteOfDay: number; endMinuteOfDay: number };
  /** Group window for repeated related events (ms). */
  groupWindowMs: number;
  /** How long delivered notifications are kept on the relay (ms). */
  retentionMs: number;
}

export const DEFAULT_NOTIFICATION_POLICY: NotificationPolicy = {
  bySeverity: {
    CRITICAL: true,
    HIGH: true,
    MEDIUM: false,
    LOW: false,
    INFO: false,
  },
  byType: {
    PC_OFFLINE: true,
    PC_ONLINE: false,
    AI_ERROR: true,
    OLLAMA_ERROR: true,
    MODEL_ERROR: true,
    DISK_WARNING: true,
    APPROVAL_REQUIRED: true,
    INVESTIGATION_COMPLETE: false,
    REMOTE_ACTION_RESULT: true,
    DEVICE_PAIRING: true,
  },
  criticalDuringQuietHours: true,
  approvalsDuringQuietHours: true,
  groupWindowMs: 10 * 60 * 1000,
  retentionMs: 30 * 24 * 60 * 60 * 1000,
};

/** Events that are never pushed regardless of severity (anti-spam floor). */
const NEVER_PUSH_TYPES = new Set<NotificationType>(['UPDATE_AVAILABLE', 'CUSTOM_ALERT', 'VOICE_ERROR', 'BACKUP_RESULT']);

/**
 * Operational event types that push when explicitly enabled even at a low
 * severity (the desktop going offline matters more than its label). Security
 * alerts are deliberately NOT here: a MEDIUM security alert stays quiet per
 * the notification rules ("normal alerts: OFF") — severity decides.
 */
const OPERATIONAL_PUSH_TYPES = new Set<NotificationType>([
  'PC_OFFLINE',
  'AI_ERROR',
  'OLLAMA_ERROR',
  'MODEL_ERROR',
  'DISK_WARNING',
  'APPROVAL_REQUIRED',
  'REMOTE_ACTION_RESULT',
  'DEVICE_PAIRING',
]);

export interface PushDecision {
  push: boolean;
  reason: string;
  /** Suggested grouping key when this event should join a group. */
  groupKey?: string;
}

/**
 * Decides whether a notification should be pushed to the phone right now.
 * Pure function: same inputs, same decision, no hidden state.
 */
export function shouldPush(
  notification: Pick<RelayNotification, 'type' | 'severity' | 'createdAt' | 'groupKey'>,
  policy: NotificationPolicy,
  now: number = Date.now()
): PushDecision {
  const typeEnabled = policy.byType[notification.type];
  if (typeEnabled === false) return { push: false, reason: `notifications for ${notification.type} are off` };
  const severityEnabled = policy.bySeverity[notification.severity];
  const operational = OPERATIONAL_PUSH_TYPES.has(notification.type) && typeEnabled === true;
  if (!severityEnabled && !operational) {
    return { push: false, reason: `${notification.severity} notifications are off` };
  }
  if (NEVER_PUSH_TYPES.has(notification.type)) {
    return { push: false, reason: `${notification.type} never pushes` };
  }
  if (inQuietHours(notification.createdAt, policy, now)) {
    const bypass =
      (notification.severity === 'CRITICAL' && policy.criticalDuringQuietHours) ||
      (notification.type === 'APPROVAL_REQUIRED' && policy.approvalsDuringQuietHours);
    if (!bypass) return { push: false, reason: 'quiet hours (notification is queued in history)' };
  }
  return {
    push: true,
    reason: 'policy allows',
    groupKey: notification.groupKey ?? defaultGroupKey(notification.type),
  };
}

export function inQuietHours(
  atIso: string,
  policy: NotificationPolicy,
  now: number = Date.now()
): boolean {
  const qh = policy.quietHours;
  if (!qh) return false;
  const minutes = new Date(atIso.length ? atIso : new Date(now).toISOString());
  const minuteOfDay = (minutes as Date).getUTCHours() * 60 + (minutes as Date).getUTCMinutes();
  if (qh.startMinuteOfDay === qh.endMinuteOfDay) return false;
  if (qh.startMinuteOfDay < qh.endMinuteOfDay) {
    return minuteOfDay >= qh.startMinuteOfDay && minuteOfDay < qh.endMinuteOfDay;
  }
  // Wraps midnight, e.g. 22:00 -> 06:00.
  return minuteOfDay >= qh.startMinuteOfDay || minuteOfDay < qh.endMinuteOfDay;
}

/** Related events of the same type group together (spec 51). */
export function defaultGroupKey(type: NotificationType): string {
  return `type:${type}`;
}

/**
 * Group-aware store for notifications (spec 50, 51, 52, 99).
 *
 * A new event whose groupKey matches a recent unacked notification UPDATES
 * that notification (count++, lastAt, latest title/body) instead of creating
 * a duplicate. Deduplication is bounded by the policy group window. History
 * retention trims expired entries. Persisted through a simple KV store.
 */
export class NotificationCenter {
  private notifications = new Map<string, RelayNotification>();

  constructor(
    private store: { get(key: string): unknown; set(key: string, value: unknown): void },
    private policy: NotificationPolicy,
    private stateKey = 'companion.notifications'
  ) {
    const saved = store.get(stateKey);
    if (Array.isArray(saved)) {
      const now = Date.now();
      for (const n of saved as RelayNotification[]) {
        if (n && typeof n.id === 'string' && now - Date.parse(n.createdAt) < policy.retentionMs) {
          this.notifications.set(n.id, n);
        }
      }
    }
  }

  /**
   * Adds an event. When a matching group exists inside the window, the
   * existing notification's count and body are updated and the SAME id is
   * returned (so one push covers N events — spec 51/52).
   */
  add(event: Omit<RelayNotification, 'id' | 'createdAt'> & { id?: string; createdAt?: string; groupCount?: number }): {
    notification: RelayNotification;
    grouped: boolean;
  } {
    const key = event.groupKey ?? defaultGroupKey(event.type);
    const now = event.createdAt ?? new Date().toISOString();
    const existing = this.findGroup(key);
    if (existing) {
      const count = (existing.groupCount ?? 1) + (event.groupCount ?? 1);
      existing.groupCount = count;
      existing.body = event.body;
      existing.title = event.title;
      existing.severity = event.severity;
      existing.groupKey = key;
      this.persist();
      return { notification: existing, grouped: true };
    }
    const notification: RelayNotification = {
      id: event.id ?? `nt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      type: event.type,
      severity: event.severity,
      title: event.title,
      body: event.body,
      createdAt: now,
      deviceName: event.deviceName,
      sensitive: event.sensitive,
      privacySummary: event.privacySummary,
      relatedAlertId: event.relatedAlertId,
      relatedInvestigationId: event.relatedInvestigationId,
      relatedCommandId: event.relatedCommandId,
      deepLink: event.deepLink,
      groupKey: key,
      groupCount: event.groupCount ?? 1,
    };
    this.notifications.set(notification.id, notification);
    this.persist();
    return { notification, grouped: false };
  }

  get(id: string): RelayNotification | undefined {
    return this.notifications.get(id);
  }

  /** Newest first, up to `limit`. */
  list(limit = 50): RelayNotification[] {
    return Array.from(this.notifications.values())
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, limit);
  }

  ack(ids: string[]): number {
    let removed = 0;
    for (const id of ids) {
      if (this.notifications.delete(id)) removed++;
    }
    if (removed) this.persist();
    return removed;
  }

  clearExpired(now: number = Date.now()): number {
    let removed = 0;
    for (const [id, n] of this.notifications) {
      if (now - Date.parse(n.createdAt) >= this.policy.retentionMs) {
        this.notifications.delete(id);
        removed++;
      }
    }
    if (removed) this.persist();
    return removed;
  }

  /** Latest notification whose groupKey matches and is inside the window. */
  private findGroup(groupKey: string): RelayNotification | undefined {
    let best: RelayNotification | undefined;
    for (const n of this.notifications.values()) {
      if (n.groupKey !== groupKey) continue;
      const age = Date.now() - Date.parse(n.createdAt);
      if (age > this.policy.groupWindowMs) continue;
      if (!best || Date.parse(n.createdAt) > Date.parse(best.createdAt)) best = n;
    }
    return best;
  }

  private persist(): void {
    this.store.set(this.stateKey, this.list(500));
  }
}
