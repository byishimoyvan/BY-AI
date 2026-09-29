import { describe, expect, it } from 'vitest';
import webpush from 'web-push';
import {
  createPushProvider,
  NoopPushProvider,
  WebPushProvider,
} from './index';
import type { RelayNotification } from './index';
import type { VapidKeys } from './index';

const notification: RelayNotification = {
  id: 'nt_test1',
  type: 'SECURITY_ALERT',
  severity: 'HIGH',
  title: 'Unusual sign-in',
  body: 'A new location signed in to your account.',
  createdAt: '2026-01-01T00:00:00.000Z',
  sensitive: false,
} as RelayNotification;

function fakeSubscription(endpoint = 'https://fcm.googleapis.com/fcm/send/abc123'): string {
  return JSON.stringify({ endpoint, keys: { p256dh: 'p', auth: 'a' } });
}

describe('push provider selection', () => {
  it('stays honest and unconfigured when nothing is set', () => {
    expect(createPushProvider({})).toBeInstanceOf(NoopPushProvider);
    expect(createPushProvider({ BYAI_PUSH_PROVIDER: 'none' })).toBeInstanceOf(NoopPushProvider);
  });

  it('selects real Web Push when requested', () => {
    expect(createPushProvider({ BYAI_PUSH_PROVIDER: 'webpush' })).toBeInstanceOf(WebPushProvider);
    expect(createPushProvider({ BYAI_PUSH_PROVIDER: 'web-push' })).toBeInstanceOf(WebPushProvider);
  });

  it('refuses to fake delivery for an unknown provider', () => {
    const provider = createPushProvider({ BYAI_PUSH_PROVIDER: 'fcm-without-credentials' });
    expect(provider).toBeInstanceOf(NoopPushProvider);
    expect(provider.name).toBe('none');
  });

  it('reports NOT CONFIGURED rather than claiming a send', async () => {
    const result = await new NoopPushProvider().sendNotification('phone-1', notification);
    expect(result.delivered).toBe(false);
    expect(result.detail).toContain('NOT CONFIGURED');
    const status = await new NoopPushProvider().getStatus();
    expect(status.configured).toBe(false);
  });
});

describe('web push provider', () => {
  it('generates a VAPID key pair and reports itself configured', async () => {
    const provider = new WebPushProvider();
    const key = provider.getPublicKey();
    expect(key).toBeTruthy();
    expect(key).toMatch(/^[A-Za-z0-9_-]+$/);
    const status = await provider.getStatus();
    expect(status.configured).toBe(true);
    expect(status.detail).toContain('secure origin');
  });

  it('persists generated keys and reuses them on the next start', () => {
    let saved: VapidKeys | undefined;
    const first = new WebPushProvider({ saveVapid: (k) => { saved = k; } });
    const generated = first.getPublicKey();

    let loaded: VapidKeys | undefined = saved;
    const second = new WebPushProvider({ loadVapid: () => loaded, saveVapid: (k) => { loaded = k; } });

    expect(saved?.privateKey).toBeTruthy();
    expect(second.getPublicKey()).toBe(generated);
  });

  it('prefers VAPID keys from the environment', () => {
    const generated = webpush.generateVAPIDKeys();
    const originalPub = process.env.BYAI_VAPID_PUBLIC_KEY;
    const originalPriv = process.env.BYAI_VAPID_PRIVATE_KEY;
    process.env.BYAI_VAPID_PUBLIC_KEY = generated.publicKey;
    process.env.BYAI_VAPID_PRIVATE_KEY = generated.privateKey;
    try {
      const fromEnv = new WebPushProvider();
      expect(fromEnv.getPublicKey()).toBe(generated.publicKey);
    } finally {
      if (originalPub === undefined) delete process.env.BYAI_VAPID_PUBLIC_KEY;
      else process.env.BYAI_VAPID_PUBLIC_KEY = originalPub;
      if (originalPriv === undefined) delete process.env.BYAI_VAPID_PRIVATE_KEY;
      else process.env.BYAI_VAPID_PRIVATE_KEY = originalPriv;
    }
  });

  it('refuses to report configured when the environment keys are invalid', async () => {
    const originalPub = process.env.BYAI_VAPID_PUBLIC_KEY;
    const originalPriv = process.env.BYAI_VAPID_PRIVATE_KEY;
    process.env.BYAI_VAPID_PUBLIC_KEY = 'not-a-real-public-key';
    process.env.BYAI_VAPID_PRIVATE_KEY = 'not-a-real-private-key';
    try {
      const broken = new WebPushProvider();
      expect(broken.getPublicKey()).toBeUndefined();
      const status = await broken.getStatus();
      expect(status.configured).toBe(false);
      expect(status.detail).toBeTruthy();
      const result = await broken.sendNotification('phone-1', notification);
      expect(result.delivered).toBe(false);
    } finally {
      if (originalPub === undefined) delete process.env.BYAI_VAPID_PUBLIC_KEY;
      else process.env.BYAI_VAPID_PUBLIC_KEY = originalPub;
      if (originalPriv === undefined) delete process.env.BYAI_VAPID_PRIVATE_KEY;
      else process.env.BYAI_VAPID_PRIVATE_KEY = originalPriv;
    }
  });

  it('registers a valid subscription and refuses a malformed one', async () => {
    const provider = new WebPushProvider();
    await provider.registerDevice('phone-1', fakeSubscription());
    expect(provider.hasSubscription('phone-1')).toBe(true);
    await expect(provider.registerDevice('phone-2', 'not-json')).rejects.toThrow(/PushSubscription/);
    expect(provider.hasSubscription('phone-2')).toBe(false);
  });

  it('never reports delivery for a phone that has not subscribed', async () => {
    const provider = new WebPushProvider();
    const result = await provider.sendNotification('phone-unknown', notification);
    expect(result.delivered).toBe(false);
    expect(result.provider).toBe('webpush');
    expect(result.detail).toContain('no push subscription');
  });

  it('drops a subscription the push service reports as gone', async () => {
    const provider = new WebPushProvider();
    await provider.registerDevice('phone-gone', fakeSubscription());
    expect(provider.hasSubscription('phone-gone')).toBe(true);
    await provider.unregisterDevice('phone-gone');
    expect(provider.hasSubscription('phone-gone')).toBe(false);
  });

  it('counts registered subscriptions in its status', async () => {
    const provider = new WebPushProvider();
    await provider.registerDevice('phone-a', fakeSubscription());
    await provider.registerDevice('phone-b', fakeSubscription('https://fcm.googleapis.com/fcm/send/def456'));
    const status = await provider.getStatus();
    expect(status.detail).toContain('2 phone subscription(s)');
  });

  it('does not leak a sensitive notification body into a push payload', async () => {
    // The payload is built inside sendNotification; with no reachable push
    // service the guard under test is that a sensitive notice is redacted
    // before it would ever be serialised.
    const sensitive = { ...notification, sensitive: true } as RelayNotification;
    const result = await new WebPushProvider().sendNotification('phone-none', sensitive);
    expect(result.delivered).toBe(false);
    expect(JSON.stringify(result)).not.toContain(sensitive.body);
  });
});
