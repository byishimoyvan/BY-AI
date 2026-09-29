import { BYAIRuntime } from '@by-ai-lab/runtime';

/**
 * `byai pair` — quick alias: create a single-use pairing code for a new
 * phone and explain the desktop-confirmation step. Pairing completes only
 * after the NEW DEVICE REQUEST is approved on the PC.
 */
export async function pairCommand(runtime: BYAIRuntime): Promise<void> {
  const log = (line: string): void => {
    process.stdout.write(`${line}\n`);
  };
  const pairing = await runtime.companion.createPairing();
  log('BY AI PAIRING');
  log('');
  log(`  Code      : ${pairing.code}`);
  log(`  Expires in: ${Math.max(0, Math.round((Date.parse(pairing.expiresAt) - Date.now()) / 1000))}s (single use)`);
  log('');
  if (pairing.relayBacked) {
    log('On the phone: BY AI → Add Device → enter this code (or scan the desktop QR).');
    log('Then APPROVE the NEW DEVICE REQUEST on this PC to finish pairing.');
    if (pairing.relayBaseUrl) log(`Relay: ${pairing.relayBaseUrl}`);
  } else {
    log('NOTE: no relay configured — this code is LOCAL ONLY and cannot be claimed.');
    log('Start the relay (npm run relay:dev) and run: byai companion pair-desktop <relay-url>');
  }
}
