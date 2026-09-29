import { RelayNotification } from './protocol';
import { WebPushProvider } from './web-push';
import type { VapidStore } from './web-push';

/**
 * Push notification provider abstraction (spec 7, 8).
 *
 * BY AI never talks to a push vendor directly from the desktop; the relay
 * owns the provider so device tokens never leave the relay boundary and the
 * desktop needs no vendor SDK. Providers are pluggable: FCM today, APNs or
 * others later, without touching the desktop or the protocol.
 *
 * SECURITY: no credentials are hardcoded. A provider is constructed only
 * when its configuration is present (env/secure storage); otherwise the
 * NoopPushProvider reports honestly that push is NOT CONFIGURED.
 */

export interface PushDeliveryResult {
  delivered: boolean;
  provider: string;
  detail: string;
}

export interface PushNotificationProvider {
  readonly name: string;
  /** Registers a phone for push. Returns a provider-specific token handle. */
  registerDevice(deviceId: string, pushToken: string): Promise<void>;
  unregisterDevice(deviceId: string): Promise<void>;
  sendNotification(deviceId: string, notification: RelayNotification): Promise<PushDeliveryResult>;
  /** Honest capability report for doctor and settings UI. */
  getStatus(): Promise<{ configured: boolean; detail: string }>;
}

/**
 * A provider that is not configured yet. Every method reports the truth:
 * nothing is delivered, nothing is faked (spec 141).
 */
export class NoopPushProvider implements PushNotificationProvider {
  readonly name = 'none';

  async registerDevice(): Promise<void> {
    /* push is not configured */
  }

  async unregisterDevice(): Promise<void> {
    /* push is not configured */
  }

  async sendNotification(deviceId: string, notification: RelayNotification): Promise<PushDeliveryResult> {
    return {
      delivered: false,
      provider: this.name,
      detail: `Push is NOT CONFIGURED. The notification "${notification.title}" for ${deviceId} was delivered to the companion app's notification center only. Configure a provider (BYAI_PUSH_PROVIDER) to enable real push.`,
    };
  }

  async getStatus(): Promise<{ configured: boolean; detail: string }> {
    return {
      configured: false,
      detail:
        'No push provider configured. The companion app receives notifications through its live connection and notification center; true background push requires configuring a provider (e.g. Firebase Cloud Messaging).',
    };
  }
}

/**
 * The provider actually in use, chosen from configuration. Secrets come only
 * from the environment; a missing secret yields the honest Noop provider.
 */
export function createPushProvider(
  env: Record<string, string | undefined> = process.env,
  store: VapidStore = {},
): PushNotificationProvider {
  const kind = (env.BYAI_PUSH_PROVIDER ?? '').trim();
  if (!kind || kind === 'none') return new NoopPushProvider();
  if (kind === 'webpush' || kind === 'web-push') return new WebPushProvider(store);
  // FCM/APNs adapters plug in here once vendor credentials exist. Without
  // credentials we refuse to fake delivery.
  return new NoopPushProvider();
}
