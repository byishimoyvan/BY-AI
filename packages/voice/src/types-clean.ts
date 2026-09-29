/**
 * Privacy-first mic states (Settings > Voice & Privacy). MIC_OFF is the
 * conservative default; nothing is ever granted implicitly.
 */
export type MicState = 'MIC_OFF' | 'MIC_ACTIVE' | 'WAKE_DETECTION_ACTIVE';

/** Wake modes. OFF is the ONLY true off — BY AI never listens silently. */
export type WakeMode = 'OFF' | 'CLAP_WAKE' | 'WAKE_WORD' | 'CLAP_AND_WAKE_WORD';

export interface VoiceSettings {
  enabled: boolean;
  state: MicState;
  wakeMode: WakeMode;
  wakeWordEnabledFlag: boolean;
  provider: 'windows-native' | 'local';
}
