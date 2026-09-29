import { MicState, WakeMode } from '../types';

export interface AudioPermissionSnapshot {
  state: MicState;
  wakeMode: WakeMode;
  granted: boolean;
  uploads: string[];
  rawAudioStored: boolean;
}

/**
 * AudioPermissionManager mirrors the microphone grant into the visible mic
 * state. BY AI never silently transitions out of MIC_OFF: every state change
 * must follow an explicit user action. The default for every field is the
 * most conservative value.
 */
export class AudioPermissionManager {
  private granted = false;
  private wakeMode: WakeMode = 'OFF';

  grant(granted: boolean): AudioPermissionSnapshot {
    this.granted = granted;
    return this.snapshot();
  }

  setWakeMode(mode: WakeMode): AudioPermissionSnapshot {
    this.wakeMode = mode;
    return this.snapshot();
  }

  /** What the user currently sees in the UI indicator. */
  micState(): MicState {
    if (!this.granted) return 'MIC_OFF';
    return this.wakeMode === 'OFF' ? 'MIC_ACTIVE' : 'WAKE_DETECTION_ACTIVE';
  }

  snapshot(): AudioPermissionSnapshot {
    return {
      state: this.micState(),
      wakeMode: this.wakeMode,
      granted: this.granted,
      uploads: [],
      rawAudioStored: false,
    };
  }
}

