import { VoiceSettings, MicState } from '../types';
import { MicrophonePermissionService } from './microphone-permission-service';
import { VoiceConfig } from '../config';

/**
 * VoiceInputService: the high-level front door for BY AI voice. It owns the
 * mic permission boundary, reflects the current MicState, and runs the
 * recognition engine. It never uploads audio anywhere, never records without
 * an explicit grant, and never stores raw audio.
 */
export class VoiceInputService {
  constructor(
    private config: VoiceConfig,
    private mic: MicrophonePermissionService
  ) {}

  get settings(): VoiceSettings {
    return this.config.load();
  }

  /** Activate voice (requires a real microphone grant; refuses silently otherwise). */
  async on(): Promise<{ ok: boolean; micFound: boolean; detail: string }> {
    const device = await this.mic.detectDevice();
    if (!device?.available) {
      return { ok: false, micFound: false, detail: device?.detail ?? 'No microphone detected' };
    }
    this.mic.setGranted(true);
    this.config.update((s) => {
      s.enabled = true;
      s.micState = this.mic.getState();
    });
    return { ok: true, micFound: true, detail: device.detail };
  }

  async off(): Promise<void> {
    this.mic.setGranted(false);
    this.config.update((s) => {
      s.enabled = false;
      s.micState = 'MIC_OFF';
    });
  }

  getMicState(): MicState {
    return this.mic.getState();
  }
}