import { TtsSettings } from '../types';
import { TextToSpeechService, TtsResult } from './text-to-speech-service';

export interface VoiceOutputStatus {
  speakerOn: boolean;
  engine: { available: boolean; detail: string };
  settings: TtsSettings;
  voices: string[];
}

/**
 * VoiceOutputService owns the [Speaker ON/OFF] switch. When the speaker is off
 * it never speaks (and says so). Speech is local, offline, and driven purely
 * by the user's settings.
 */
export class VoiceOutputService {
  constructor(
    private tts: TextToSpeechService,
    private settings: TtsSettings,
    private onSettings?: (s: TtsSettings) => void,
  ) {}

  get speakerOn(): boolean {
    return this.settings.enabled;
  }

  setSpeaker(on: boolean): TtsSettings {
    this.settings = { ...this.settings, enabled: on };
    this.onSettings?.(this.settings);
    return this.settings;
  }

  update(patch: Partial<TtsSettings>): TtsSettings {
    this.settings = { ...this.settings, ...patch };
    this.onSettings?.(this.settings);
    return this.settings;
  }

  getSettings(): TtsSettings {
    return this.settings;
  }

  async status(): Promise<VoiceOutputStatus> {
    const engine = await this.tts.available();
    return {
      speakerOn: this.speakerOn,
      engine,
      settings: this.settings,
      voices: engine.available ? await this.tts.listVoices() : [],
    };
  }

  /** Speaks when the speaker is on; returns an honest refusal when off. */
  async say(text: string): Promise<TtsResult> {
    if (!this.settings.enabled) {
      return { ok: false, detail: 'speaker is OFF (run: byai voice on) to enable' };
    }
    return this.tts.speak(text, {
      voice: this.settings.voice,
      rate: Math.round((this.settings.speed - 1) * 10),
      volume: this.settings.volume,
    });
  }
}
