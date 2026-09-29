import { VoiceSettings, VoiceEngineStatus, MicState, WakeMode, VoiceCommand } from './types';
import { VoiceConfig } from './config';
import { MicrophonePermissionService } from './mic/microphone-permission-service';
import { VoiceInputService } from './mic/voice-input-service';
import { detectMicDevices } from './mic/windows-audio';
import { createRecognizer, SpeechRecognitionService } from './recognition/speech-recognition';
import { RecognizerProvider } from './types';
import { VoiceCommandService } from './command/voice-command-service';
import { TextToSpeechService } from './tts/text-to-speech-service';
import { VoiceOutputService } from './tts/voice-output-service';
import { WakeManager, WAKE_MODES } from './wake/wake-manager';
import { ClapDetector } from './wake/clap-detector';
import { LocalWakeWordProvider, DEFAULT_WAKE_WORD } from './wake/wake-word';

export interface VoiceStatusReport {
  settings: VoiceSettings;
  micState: MicState;
  engine: VoiceEngineStatus;
  tts: { available: boolean; detail: string; speakerOn: boolean };
  wake: { mode: WakeMode; detectionActive: boolean; detail: string };
}

export class VoiceService {
  private readonly config: VoiceConfig;
  private readonly mic: MicrophonePermissionService;
  private readonly input: VoiceInputService;
  private readonly tts: TextToSpeechService;
  private readonly output: VoiceOutputService;
  private readonly commands: VoiceCommandService;
  private readonly wake: WakeManager;
  private readonly wakeWord: LocalWakeWordProvider;
  private recognizer: RecognizerProvider | null = null;
  private stt: SpeechRecognitionService | null = null;

  constructor(options: { dir: string; logger?: { info(m: string): void; warn(m: string): void } }) {
    this.config = new VoiceConfig(options.dir);
    this.mic = new MicrophonePermissionService();
    this.input = new VoiceInputService(this.config, this.mic);
    this.tts = new TextToSpeechService();
    this.output = new VoiceOutputService(this.tts, this.config.load().tts, (s) => {
      this.config.update((cur) => {
        cur.tts = s;
      });
    });
    this.commands = new VoiceCommandService();
    const settings = this.config.load();
    this.wake = new WakeManager({
      initialMode: settings.wakeMode,
      detector: new ClapDetector({ sampleRate: 16000, frameSize: 160 }),
      logger: options.logger,
    });
    this.wakeWord = new LocalWakeWordProvider(settings.wakeWord || DEFAULT_WAKE_WORD);
    this.mic.setWakeListening(settings.wakeMode !== 'OFF');
    if (settings.enabled) {
      this.mic.setGranted(true);
      this.wake.grantMic(true);
    }
  }

  loadSettings(): VoiceSettings {
    return this.config.load();
  }

  getMicState(): MicState {
    return this.mic.getState();
  }

  /**
   * Applies a microphone grant to BOTH the permission service and the wake
   * manager, so the mic indicator and the wake listener can never disagree.
   */
  setMicGranted(granted: boolean): MicState {
    this.mic.setWakeListening(this.wake.mode !== 'OFF');
    this.mic.setGranted(granted);
    this.wake.grantMic(granted);
    this.config.update((cur) => {
      cur.enabled = granted;
      cur.micState = this.mic.getState();
    });
    return this.mic.getState();
  }

  async on(): Promise<{ ok: boolean; detail: string }> {
    const device = await detectMicDevices();
    if (!device?.available) {
      return { ok: false, detail: device?.detail ?? 'No microphone detected' };
    }
    this.setMicGranted(true);
    return { ok: true, detail: device.detail };
  }

  async off(): Promise<void> {
    await this.input.off();
    this.setMicGranted(false);
  }

  setWakeMode(mode: WakeMode): { mode: WakeMode; detail: string } {
    if (WAKE_MODES.indexOf(mode) === -1) {
      throw new Error('Unknown wake mode: ' + String(mode) + '. Allowed: ' + WAKE_MODES.join(' | '));
    }
    const s = this.wake.setMode(mode);
    this.config.update((cur) => {
      cur.wakeMode = mode;
    });
    this.mic.setWakeListening(mode !== 'OFF');
    this.config.update((cur) => {
      cur.micState = this.mic.getState();
    });
    return { mode, detail: s.detail };
  }

  wakeStatus(): { mode: WakeMode; detectionActive: boolean; mic: MicState; lastWakeMs: number } {
    const s = this.wake.status();
    return { mode: s.mode, detectionActive: s.detectionActive, mic: s.mic, lastWakeMs: this.wake.lastWake() };
  }

  /** Feeds one captured PCM frame to the wake engine (real frames only). */
  feedWakeFrame(frame: Int16Array): void {
    this.wake.feedClapFrame(frame);
  }

  /** Checks a REAL transcript against the wake word and reports what happened. */
  checkWakeWord(transcript: string): { matched: boolean; wakeFired: boolean; detail: string } {
    const before = this.wake.lastWake();
    const m = this.wakeWord.match(transcript);
    if (m.matched) this.wake.onWakeWordMatch();
    const fired = m.matched && this.wake.lastWake() > before;
    return {
      matched: m.matched,
      wakeFired: fired,
      detail: fired
        ? m.detail + '; wake fired'
        : m.matched
          ? m.detail + '; no wake fired (mode ' + this.wake.mode + ' / mic not granted)'
          : m.detail,
    };
  }

  async say(text: string): Promise<{ ok: boolean; detail: string }> {
    return this.output.say(text);
  }

  setSpeaker(on: boolean): { speakerOn: boolean } {
    const s = this.output.setSpeaker(on);
    return { speakerOn: s.enabled };
  }

  async listen(timeoutMs = 8000): Promise<{ transcript: string; confidence: number; detail: string }> {
    if (!this.mic.canListen()) {
      return { transcript: '', confidence: 0, detail: 'microphone is OFF (run: byai voice on)' };
    }
    if (!this.stt) {
      this.recognizer = await createRecognizer();
      this.stt = new SpeechRecognitionService(this.recognizer);
    }
    if (!this.stt.available) {
      return { transcript: '', confidence: 0, detail: this.stt.detail };
    }
    const r = await this.stt.recognize({ timeoutMs });
    if (!r) {
      return { transcript: '', confidence: 0, detail: 'no speech recognized (silence or no input)' };
    }
    return { transcript: r.transcript, confidence: r.confidence, detail: 'recognized with ' + this.stt.detail };
  }

  /** Maps a transcript to an intent; never executes or grants anything itself. */
  interpret(transcript: string): VoiceCommand {
    return this.commands.classify(transcript);
  }

  async status(): Promise<VoiceStatusReport> {
    const mic = (await detectMicDevices()) ?? {
      available: false,
      detected: null,
      detail: 'No capture device enumerated by Windows',
    };
    const sttProbe = await (async () => {
      if (!this.recognizer) this.recognizer = await createRecognizer();
      return { available: this.recognizer.available, detail: this.recognizer.detail };
    })();
    const ttsAvail = await this.tts.available();
    const wakeStatus = this.wake.status();
    return {
      settings: this.config.load(),
      micState: this.mic.getState(),
      engine: {
        supported: mic.available && (sttProbe.available || ttsAvail.available),
        provider: this.config.load().provider,
        stt: sttProbe,
        tts: ttsAvail,
        capture: { available: mic.available, detail: mic.detail, detected: mic.detected },
        wake: {
          clapEngineBuilt: true,
          realCaptureAvailable: false,
          detail: 'ClapDetector is real and unit-tested; live clap listening needs a native microphone capture path (not installed).',
        },
      },
      tts: { ...ttsAvail, speakerOn: this.output.speakerOn },
      wake: {
        mode: wakeStatus.mode,
        detectionActive: wakeStatus.detectionActive,
        detail: wakeStatus.detail,
      },
    };
  }
}
