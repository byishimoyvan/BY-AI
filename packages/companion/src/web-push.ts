import webpush from 'web-push';
import type { PushSubscription } from 'web-push';
import type { RelayNotification } from './protocol';
import type { PushDeliveryResult, PushNotificationProvider } from './push';

/** A VAPID key pair. The public half is given to the phone; the secret never leaves the relay. */
export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

/** Persistence hooks so keys survive a relay restart without living in source. */
export interface VapidStore {
  loadVapid?(): VapidKeys | undefined;
  saveVapid?(keys: VapidKeys): void;
}

interface StoredSubscription {
  subscription: PushSubscription;
  endpoint: string;
  createdAt: string;
}

function parseSubscription(raw: string): PushSubscription | undefined {
  try {
    const parsed = JSON.parse(raw) as PushSubscription;
    if (parsed && typeof parsed.endpoint === 'string' && parsed.endpoint) return parsed;
  } catch {
    /* a malformed subscription is simply not registerable */
  }
  return undefined;
}

/**
 * Real Web Push (VAPID) provider for the companion app.
 *
 * Unlike FCM this needs no vendor account: the phone subscribes through the
 * browser Push API and the relay signs each send with its own VAPID key. The
 * browser only accepts a subscription from a SECURE CONTEXT, so this provider
 * can only deliver to a phone that reached the relay over HTTPS (or localhost).
 * That limit is reported honestly instead of being papered over.
 */
export class WebPushProvider implements PushNotificationProvider {
  readonly name = 'webpush';

  private readonly store: VapidStore;
  private readonly subscriptions = new Map<string, StoredSubscription>();
  private keys: VapidKeys | undefined;
  private configured = false;
  private detail = '';

  constructor(store: VapidStore = {}) {
    this.store = store;

    const fromEnv: VapidKeys | undefined =
      process.env.BYAI_VAPID_PUBLIC_KEY && process.env.BYAI_VAPID_PRIVATE_KEY
        ? { publicKey: process.env.BYAI_VAPID_PUBLIC_KEY, privateKey: process.env.BYAI_VAPID_PRIVATE_KEY }
        : undefined;

    if (fromEnv) {
      this.keys = fromEnv;
      this.applyKeys();
      return;
    }

    const persisted = store.loadVapid?.();
    if (persisted) {
      this.keys = persisted;
      this.applyKeys();
      return;
    }

    try {
      const generated = webpush.generateVAPIDKeys();
      this.keys = { publicKey: generated.publicKey, privateKey: generated.privateKey };
      store.saveVapid?.(this.keys);
      this.applyKeys();
    } catch (err) {
      this.configured = false;
      this.detail = `VAPID keys could not be generated: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private applyKeys(): void {
    if (!this.keys) return;
    try {
      webpush.setVapidDetails('mailto:by-ai@localhost', this.keys.publicKey, this.keys.privateKey);
      this.configured = true;
      this.detail = `Web Push is active with VAPID key ${this.keys.publicKey.slice(0, 12)}...`;
    } catch (err) {
      this.configured = false;
      this.detail = `VAPID keys were rejected: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /** The public half, which the phone needs in order to subscribe. */
  getPublicKey(): string | undefined {
    return this.configured ? this.keys?.publicKey : undefined;
  }

  hasSubscription(deviceId: string): boolean {
    return this.subscriptions.has(deviceId);
  }

  async registerDevice(deviceId: string, pushToken: string): Promise<void> {
    const subscription = parseSubscription(pushToken);
    if (!subscription) {
      throw new Error('the push subscription is not a valid PushSubscription JSON payload');
    }
    this.subscriptions.set(deviceId, {
      subscription,
      endpoint: subscription.endpoint,
      createdAt: new Date().toISOString(),
    });
  }

  async unregisterDevice(deviceId: string): Promise<void> {
    this.subscriptions.delete(deviceId);
  }

  async sendNotification(deviceId: string, notification: RelayNotification): Promise<PushDeliveryResult> {
    const entry = this.subscriptions.get(deviceId);
    if (!this.configured) {
      return { delivered: false, provider: this.name, detail: this.detail || 'Web Push is NOT CONFIGURED.' };
    }
    if (!entry) {
      return {
        delivered: false,
        provider: this.name,
        detail: `The phone ${deviceId} has no push subscription. Open the companion app once on a secure (HTTPS) origin to subscribe.`,
      };
    }

    // A sensitive notification never leaves its title in a push payload.
    const payload = JSON.stringify({
      id: notification.id,
      type: notification.type,
      severity: notification.severity,
      title: notification.title,
      body: notification.sensitive ? '' : notification.body,
      createdAt: notification.createdAt,
    });

    try {
      await webpush.sendNotification(entry.subscription, payload, { TTL: 300 });
      return { delivered: true, provider: this.name, detail: 'Delivered by Web Push (VAPID).' };
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        this.subscriptions.delete(deviceId);
        return {
          delivered: false,
          provider: this.name,
          detail: `The push subscription for ${deviceId} is gone (HTTP ${status}); it was removed. The phone must open the app again to resubscribe.`,
        };
      }
      return {
        delivered: false,
        provider: this.name,
        detail: `Web Push failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  async getStatus(): Promise<{ configured: boolean; detail: string }> {
    const subs = this.subscriptions.size;
    return {
      configured: this.configured,
      detail: this.configured
        ? `${this.detail} ${subs} phone subscription(s) registered. Note: browsers only allow push from a secure origin (HTTPS or localhost), so the companion app must be opened over HTTPS for background alerts.`
        : this.detail,
    };
  }
}
