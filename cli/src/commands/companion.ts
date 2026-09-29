import { BYAIRuntime } from '@by-ai-lab/runtime';

/**
 * Phase 11: `byai companion` — mobile companion management.
 *
 * Subcommands:
 *   status                     honest relay/pairing/connection snapshot
 *   pair-desktop <relay-url>   register THIS desktop with the relay
 *   connect | disconnect       start/stop the outbound relay connection
 *   devices                    list paired phones
 *   revoke <deviceId>          revoke a phone immediately
 *   test-pairing               create a pairing code and print it + QR data
 */
export async function companionCommand(runtime: BYAIRuntime, args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  const log = (line: string): void => {
    process.stdout.write(`${line}\n`);
  };

  if (sub === 'pair-desktop') {
    const relayUrl = rest[0]?.trim();
    if (!relayUrl) {
      log('Usage: byai companion pair-desktop <relay-url>   e.g. http://192.168.1.20:8787');
      return;
    }
    // Ask the relay for a desktop enrollment slot and store the credentials.
    const base = relayUrl.endsWith('/') ? relayUrl : `${relayUrl}/`;
    const res = await fetch(new URL('api/v1/desktop/enroll', base).toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: process.env.COMPUTERNAME ?? 'BY AI Desktop', platform: 'Windows' }),
    }).catch(() => undefined);
    if (!res || !res.ok) {
      log(`Could not reach the relay at ${relayUrl}. Start it first: npm run relay:dev`);
      return;
    }
    const body = (await res.json()) as { ok: boolean; deviceId?: string; token?: string; error?: string };
    if (!body.ok || !body.deviceId || !body.token) {
      log(`Enrollment refused: ${body.error ?? 'unknown error'}`);
      return;
    }
    runtime.companion.setCredentials({ relayUrl, deviceId: body.deviceId, token: body.token });
    log(`Desktop enrolled as ${body.deviceId}. The token is stored hashed at the relay.`);
    log('Start the connection: byai companion connect');
    return;
  }

  if (sub === 'connect') {
    const result = await runtime.companion.connect();
    if (!result.ok) {
      log(`Companion connect failed: ${result.detail}`);
      return;
    }
    log(`Companion: ${result.detail} (Ctrl+C to stop; state persists in the runtime.)`);
    await new Promise(() => undefined); // keep the process alive for the stream
    return;
  }

  if (sub === 'disconnect') {
    runtime.companion.stop();
    log('Companion connection stopped.');
    return;
  }

  if (sub === 'devices') {
    const state = runtime.companion.getState();
    if (!state.devices.length) {
      log('No phones paired yet. Pair from the desktop (Settings → Pair New Phone) or `byai companion test-pairing`.');
      return;
    }
    for (const d of state.devices) {
      log(`${d.name}  [${d.platform}]  ${d.deviceId}`);
      log(`  paired ${d.pairedAt}; permissions: ${JSON.stringify(d.permissions)}`);
    }
    return;
  }

  if (sub === 'revoke') {
    const deviceId = rest[0]?.trim();
    if (!deviceId) {
      log('Usage: byai companion revoke <deviceId>');
      return;
    }
    const ok = runtime.companion.revokeDevice(deviceId);
    log(ok ? `Device ${deviceId} revoked immediately.` : `Unknown device ${deviceId}.`);
    return;
  }

  if (sub === 'test-pairing') {
    const state = runtime.companion.getState();
    const pairing = await runtime.companion.createPairing();
    log('PAIRING CODE (valid 10 minutes, single use):');
    log(`  ${pairing.code}`);
    if (pairing.relayBacked) log(`Claim it in the phone app at: ${pairing.relayBaseUrl}/  (enter code ${pairing.code})`);
    else if (state.relayUrl) log('NOTE: the relay did not answer, so this code is LOCAL ONLY and cannot be claimed by a phone.');
    else log('No relay configured yet — run `byai companion pair-desktop <relay-url>` first.');
    return;
  }

  // status (default)
  const state = runtime.companion.getState();
  log('COMPANION STATUS');
  log(`  relay        : ${state.relayUrl ?? 'NOT CONFIGURED'}`);
  log(`  connection   : ${state.connection}`);
  if (state.lastError) log(`  last error   : ${state.lastError}`);
  log(`  paired phones: ${state.devices.length}`);
  for (const d of state.devices) log(`    - ${d.name} (${d.platform}) [${d.deviceId}]`);
  log(`  notifications: ${state.notifications.length}`);
}
