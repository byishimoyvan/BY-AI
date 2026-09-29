import path from 'path';
import { BYAIRuntime } from '@by-ai-lab/runtime';
import { isWakeServiceRunning, listenForDoubleClap } from '@by-ai-lab/voice';
import { PROJECT_ROOT } from '../bootstrap';

/** Reads the pid the service heartbeat file reports. */
function readWakeServicePid(): number | null {
  try {
    const stateDir = path.join(process.env.BYAI_STATE_DIR ?? path.join(process.cwd(), 'workspace', 'temp'));
    const raw = JSON.parse(require('fs').readFileSync(path.join(stateDir, 'wake-service.json'), 'utf-8'));
    return typeof raw.pid === 'number' ? raw.pid : null;
  } catch {
    return null;
  }
}

/** Asks the running service to stop via its loopback IPC pipe. */
async function stopWakeService(): Promise<boolean> {
  const net = await import('net');
  const { WAKE_IPC_PIPE } = await import('@by-ai-lab/voice');
  return new Promise((resolve) => {
    const socket = net.createConnection(`\\\\.\\pipe\\${WAKE_IPC_PIPE}`, () => {
      socket.write('stop\n');
    });
    socket.on('data', () => {
      socket.end();
    });
    socket.on('close', () => setTimeout(() => resolve(!isWakeServiceRunning()), 1500));
    socket.on('error', () => resolve(false));
  });
}

/**
 * `byai voice status|on|off|say|listen|interpret|voices`
 *
 * Every line is the result of a REAL Windows check. Voice is off by default:
 * nothing listens until `byai voice on` grants the microphone, and the wake
 * mode stays OFF unless it is explicitly set with `byai wake <mode>`.
 */
export async function voiceCommand(runtime: BYAIRuntime, args: { positional: string[] }): Promise<void> {
  const sub = (args.positional[0] ?? 'status').toLowerCase();

  switch (sub) {
    case 'status': {
      const s = await runtime.voiceStatus();
      console.log('BY AI voice');
      console.log('-----------');
      console.log(`Enabled    : ${s.settings.enabled ? 'yes' : 'no (default)'}`);
      console.log(`Mic state  : ${s.micState}`);
      console.log(`Microphone : ${s.engine.capture.available ? s.engine.capture.detail + ' -> ' + s.engine.capture.detected : s.engine.capture.detail}`);
      console.log(`STT        : ${s.engine.stt.available ? 'available' : 'unavailable'} (${s.engine.stt.detail})`);
      console.log(`TTS        : ${s.engine.tts.available ? 'available' : 'unavailable'} (${s.tts.detail}); speaker=${s.tts.speakerOn ? 'ON' : 'OFF'}`);
      console.log(`Wake mode  : ${s.wake.mode} (detection ${s.wake.detectionActive ? 'ACTIVE' : 'inactive'})`);
      console.log(`Uploads    : ${s.settings.privacy.uploads.length === 0 ? 'none (BY AI never uploads mic audio)' : s.settings.privacy.uploads.join(', ')}`);
      console.log(`Raw audio  : ${s.settings.privacy.storeRawAudio ? 'stored (not default!)' : 'never stored'}`);
      console.log(`Hint       : byai voice on | byai voice say "hello" | byai wake CLAP_WAKE`);
      return;
    }

    case 'on': {
      const r = await runtime.voice().on();
      console.log(`Microphone : ${r.detail}`);
      console.log(`Result     : ${r.ok ? 'OK - voice enabled; mic state=' + runtime.voice().getMicState() : 'FAIL - no usable microphone'}`);
      return;
    }

    case 'off': {
      await runtime.voice().off();
      console.log('Result     : OK - voice disabled; mic state=' + runtime.voice().getMicState());
      return;
    }

    case 'speaker': {
      const on = (args.positional[1] ?? 'on').toLowerCase() !== 'off';
      const r = runtime.voice().setSpeaker(on);
      console.log(`Speaker    : ${r.speakerOn ? 'ON' : 'OFF'}`);
      return;
    }

    case 'say': {
      const text = args.positional.slice(1).join(' ').trim();
      if (!text) {
        console.log('Usage: byai voice say "text to speak"');
        return;
      }
      const r = await runtime.voice().say(text);
      console.log(`TTS        : ${r.ok ? 'OK' : 'FAIL'} (${r.detail})`);
      return;
    }

    case 'listen': {
      const r = await runtime.voice().listen(Number(args.positional[1] ?? 8000));
      if (!r.transcript) {
        console.log(`Listen     : nothing recognized (${r.detail})`);
        return;
      }
      console.log(`Transcript : "${r.transcript}" (confidence ${r.confidence.toFixed(2)})`);
      const intent = runtime.voice().interpret(r.transcript);
      console.log(`Intent     : ${intent.intent}${intent.actions.length ? ' -> ' + intent.actions.map((a) => a.type).join(', ') : ''}`);
      return;
    }

    case 'interpret': {
      const text = args.positional.slice(1).join(' ').trim();
      if (!text) {
        console.log('Usage: byai voice interpret "some words"');
        return;
      }
      const c = runtime.voice().interpret(text);
      console.log(`Transcript : "${c.raw}"`);
      console.log(`Intent     : ${c.intent} (confidence ${c.confidence})`);
      if (c.actions.length === 0) {
        console.log('Actions    : none (no guessed commands)');
      } else {
        for (const a of c.actions) console.log(`- ${a.type} ${JSON.stringify(a.payload)}`);
      }
      return;
    }

    default: {
      console.log(`Unknown subcommand: ${sub}`);
      console.log('Usage: byai voice <status|on|off|speaker|say|listen|interpret>');
    }
  }
}

const WAKE_HELP =
  'Usage: byai wake <status|set|on|off|grant|revoke|service|test>\n' +
  '       byai wake on [CLAP_WAKE|WAKE_WORD|CLAP_AND_WAKE_WORD]\n' +
  '       byai wake service status|start|stop   — background wake service (works with UI closed)\n' +
  '       byai wake test                        — listen for a real double clap (works without AI)';

/**
 * `byai wake status|set|grant|revoke|test-word`
 *
 * The wake engine is real but conservative: setting a mode never turns on the
 * microphone by itself. Listening only starts when the mic is granted AND a
 * mode other than OFF is active, and a wake fires only on a real double-clap
 * or a real transcript match.
 */
export async function wakeCommand(runtime: BYAIRuntime, args: { positional: string[] }): Promise<void> {
  const sub = (args.positional[0] ?? 'status').toLowerCase();
  const voice = runtime.voice();

  switch (sub) {
    case 'status': {
      const s = voice.wakeStatus();
      console.log('BY AI wake');
      console.log('-----------');
      console.log(`Mode       : ${s.mode}`);
      console.log(`Mic state  : ${s.mic}`);
      console.log(`Listening  : ${s.detectionActive ? 'YES' : 'no'}`);
      console.log(`Last wake  : ${s.lastWakeMs === 0 ? 'never in this session' : new Date(s.lastWakeMs).toISOString()}`);
      return;
    }

    case 'set': {
      const mode = (args.positional[1] ?? '').toUpperCase();
      if (!mode) {
        console.log(WAKE_HELP);
        return;
      }
      try {
        const r = runtime.setWakeMode(mode as never);
        console.log(`Mode       : ${r.mode}`);
        console.log(`Detail     : ${r.detail}`);
        if (r.mode !== 'OFF' && !voice.wakeStatus().detectionActive) {
          console.log('Note       : run "byai voice on" to grant the microphone before BY AI can listen for wake events.');
        }
      } catch (err) {
        console.log(`Result     : FAIL - ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    case 'off':
    case 'disable': {
      const r = runtime.setWakeMode('OFF' as never);
      console.log(`Mode       : ${r.mode}`);
      console.log(`Detail     : ${r.detail}`);
      return;
    }

    case 'on':
    case 'enable': {
      // Enabling a wake mode is the explicit user opt-in required by the
      // privacy rules; the microphone grant stays a separate, visible step.
      const mode = (args.positional[1] ?? 'CLAP_WAKE').toUpperCase();
      const r = runtime.setWakeMode(mode as never);
      console.log(`Mode       : ${r.mode}`);
      console.log(`Detail     : ${r.detail}`);
      if (!voice.wakeStatus().detectionActive) {
        console.log('Note       : run "byai voice on" to grant the microphone before BY AI can listen for wake events.');
      }
      return;
    }

    case 'grant': {
      await voice.on();
      console.log(`Mic state  : ${voice.getMicState()}`);
      return;
    }

    case 'revoke': {
      await voice.off();
      console.log(`Mic state  : ${voice.getMicState()}`);
      return;
    }

    case 'test-word': {
      const phrase = args.positional.slice(1).join(' ').trim();
      if (!phrase) {
        console.log('Usage: byai wake test-word "hey by do something"');
        return;
      }
      const r = voice.checkWakeWord(phrase);
      console.log(`Transcript : "${phrase}"`);
      console.log(`Wake word  : ${r.matched ? 'MATCHED' : 'no match'}`);
      console.log(`Result     : ${r.wakeFired ? 'wake fired' : 'no wake fired'} (${r.detail})`);
      return;
    }

    case 'service': {
      const sub2 = (args.positional[1] ?? 'status').toLowerCase();
      const { spawn } = await import('child_process');
      const running = isWakeServiceRunning();
      if (sub2 === 'status') {
        console.log(`Wake service: ${running ? 'RUNNING' : 'STOPPED'}${running ? ` (pid ${readWakeServicePid() ?? '?'})` : ''}`);
        console.log('The service listens for double claps even when the BY AI window is closed.');
        console.log('Start it:   byai wake service start');
        return;
      }
      if (sub2 === 'start') {
        if (running) {
          console.log('Wake service is already RUNNING (single instance).');
          return;
        }
        console.log('Starting the background wake service...');
        const script = path.join(PROJECT_ROOT, 'services', 'wake-service', 'src', 'index.ts');
        const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', script], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          env: {
            ...process.env,
            BYAI_STATE_DIR: path.join(runtime.config.workspaceRoot, 'temp'),
            BYAI_PROJECT_ROOT: PROJECT_ROOT,
          },
        });
        child.unref();
        // Give it a moment, then check honestly.
        await new Promise((r) => setTimeout(r, 4000));
        if (isWakeServiceRunning()) {
          console.log(`Wake service RUNNING (pid ${readWakeServicePid()}). Clap twice to wake BY AI.`);
          console.log('It keeps listening even when the BY AI window is closed.');
        } else {
          console.log('The service did not report running within 4s. Check workspace/logs/wake-service.log');
          process.exitCode = 1;
        }
        return;
      }
      if (sub2 === 'stop') {
        if (!running) {
          console.log('Wake service is not running.');
          return;
        }
        const stopped = await stopWakeService();
        console.log(stopped ? 'Wake service STOPPED.' : 'Could not confirm the stop; check workspace/logs/wake-service.log');
        return;
      }
      console.log('Usage: byai wake service <status|start|stop>');
      return;
    }

    case 'test': {
      // Real double-clap test — works even when Ollama/AI is offline.
      console.log('Listening for a double clap (up to 15 s)... CLAP CLAP');
      const result = await listenForDoubleClap(15_000, (line) => console.log(`  ${line}`));
      if (result.detected) {
        console.log(`DOUBLE CLAP DETECTED at ${result.at} (level ${result.level !== undefined ? result.level.toFixed(3) : 'n/a'}).`);
        console.log('Wake capability: READY.');
      } else {
        console.log('No double clap detected within the window.');
        console.log(`Mic detail: ${result.micDetail}`);
        console.log('If the mic was denied, check Windows Settings > Privacy > Microphone.');
        process.exitCode = 1;
      }
      return;
    }

    default:
      console.log('Unknown subcommand: ' + sub);
      console.log(WAKE_HELP);
  }
}
