import { MicState, WakeMode, MicrophoneDeviceInfo } from '../types';
import { ClapDetector } from './clap-detector';

export const WAKE_MODES: WakeMode[] = ['OFF', 'CLAP_WAKE', 'WAKE_WORD', 'CLAP_AND_WAKE_WORD'];

export interface WakeManagerStatus {
  enabled: boolean;
  mode: WakeMode;
  mic: MicState;
  detectionActive: boolean;
  privacy: { listensRetainedSamples: false };
  device: MicrophoneDeviceInfo | null;
  detail: string;
}

export interface WakeManagerOptions {
  initialMode?: WakeMode;
  detector?: ClapDetector;
  logger?: { info(m: string): void; warn(m: string): void };
}

/**
 * WakeManager owns the wake state machine. It NEVER starts a hidden recording,
 * never retains raw audio and never grants itself anything:
 *  - leaving OFF requires an explicit user grant (mic); and
 *  - a REAL wake only fires when a REAL double-clap / wake-word was observed.
 */
export class WakeManager {
  private current: WakeMode;
  private granted = false;
  private micState: MicState = 'MIC_OFF';
  private lastWakeMs = 0;
  private readonly detector: ClapDetector | undefined;
  private readonly logger: { info(m: string): void; warn(m: string): void };

  constructor(options: WakeManagerOptions = {}) {
    const initial = options.initialMode ?? 'OFF';
    if (WAKE_MODES.indexOf(initial) === -1) {
      throw new Error('Unknown wake mode "' + String(initial) + '". Allowed: ' + WAKE_MODES.join(' | '));
    }
    this.current = initial;
    this.detector = options.detector;
    this.logger = options.logger ?? { info: () => {}, warn: () => {} };
  }

  get mode(): WakeMode {
    return this.current;
  }

  /** Explicit user grant: the only entry point that may turn the mic on. */
  grantMic(granted: boolean): void {
    this.granted = granted;
    if (!granted) {
      this.micState = 'MIC_OFF';
    } else {
      this.micState = this.current === 'OFF' ? 'MIC_ACTIVE' : 'WAKE_DETECTION_ACTIVE';
    }
    this.logger.info('mic grant=' + granted + ' -> state ' + this.micState);
  }

  getMicState(): MicState {
    return this.micState;
  }

  setMode(mode: WakeMode): WakeManagerStatus {
    if (WAKE_MODES.indexOf(mode) === -1) {
      throw new Error('Unknown wake mode "' + String(mode) + '". Allowed: ' + WAKE_MODES.join(' | '));
    }
    if (this.current !== mode) {
      this.logger.info('wake mode ' + this.current + ' -> ' + mode);
      this.current = mode;
      if (this.granted) {
        this.micState = mode === 'OFF' ? 'MIC_ACTIVE' : 'WAKE_DETECTION_ACTIVE';
      }
    }
    return this.status();
  }

  /** Feeds one PCM frame while CLAP wake is active. Never stores audio. */
  feedClapFrame(frame: Int16Array): void {
    const inClapMode = this.mode === 'CLAP_WAKE' || this.mode === 'CLAP_AND_WAKE_WORD';
    if (!inClapMode || !this.granted) {
      return;
    }
    const events = this.detector ? this.detector.feed(frame) : [];
    for (const e of events) {
      if (e.kind === 'double_clap') {
        this.onWake('CLAP');
      }
    }
  }

  /** Real wake-word match (verified upstream, never assumed). */
  onWakeWordMatch(): void {
    const inWordMode = this.mode === 'WAKE_WORD' || this.mode === 'CLAP_AND_WAKE_WORD';
    if (inWordMode && this.granted) {
      this.onWake('WAKE_WORD');
    }
  }

  onWake(source: string): void {
    this.lastWakeMs = Date.now();
    this.logger.info('wake fired via ' + source + ' at ' + this.lastWakeMs);
  }

  lastWake(): number {
    return this.lastWakeMs;
  }

  status(): WakeManagerStatus {
    const listening = this.mode !== 'OFF' && this.granted;
    return {
      enabled: this.mode !== 'OFF',
      mode: this.current,
      mic: this.micState,
      detectionActive: listening,
      privacy: { listensRetainedSamples: false },
      device: null,
      detail: ['mode=' + this.current, 'mic=' + this.micState, listening ? 'listening=YES' : 'listening=NO'].join(' | '),
    };
  }
}

