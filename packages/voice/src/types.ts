/** Privacy-conservative microphone states (Settings → Voice & Privacy). */
export type MicState = 'MIC_OFF' | 'MIC_ACTIVE' | 'WAKE_DETECTION_ACTIVE';

/** Wake detection modes. OFF is the default — nothing ever listens silently. */
export type WakeMode = 'OFF' | 'CLAP_WAKE' | 'WAKE_WORD' | 'CLAP_AND_WAKE_WORD';

export interface TtsSettings {
  enabled: boolean;
  voice: string;
  speed: number; // 0.5..2.0
  volume: number; // 0..100
  pitch: number; // -10..+10 (Windows System.Speech rate/tone offset)
}

export interface VoiceSettings {
  enabled: boolean;
  micState: MicState;
  wakeMode: WakeMode;
  wakeWord: string;
  wakeWordEnabledFlagged: boolean;
  provider: 'windows-native' | 'local';
  tts: TtsSettings;
  privacy: {
    /** NEVER upload microphone audio anywhere unless listed here. */
    uploads: string[];
    /** Raw audio is never persisted; only resulting text may be stored. */
    storeRawAudio: boolean;
    rememberPhrases: boolean;
  };
}

/** Conservative defaults: everything off, nothing uploaded, no raw audio kept. */
export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  enabled: false,
  micState: 'MIC_OFF',
  wakeMode: 'OFF',
  wakeWord: 'hey by',
  wakeWordEnabledFlagged: false,
  provider: 'windows-native',
  tts: { enabled: false, voice: 'default', speed: 1, volume: 100, pitch: 0 },
  privacy: { uploads: [], storeRawAudio: false, rememberPhrases: false },
};

export interface MicrophoneDeviceInfo {
  available: boolean;
  detected: string | null;
  detail: string;
}

export interface VoiceEngineStatus {
  supported: boolean;
  provider: 'windows-native' | 'local';
  stt: { available: boolean; detail: string };
  tts: { available: boolean; detail: string };
  capture: { available: boolean; detail: string; detected?: string | null };
  wake: { clapEngineBuilt: boolean; realCaptureAvailable: boolean; detail: string };
}

/** Events emitted by the wake manager (single source of truth for mic state). */
export interface WakeEvents {
  onWake?: () => void;
  onClap?: () => void;
  onMicState?: (state: MicState) => void;
}

export interface SpeechRecognitionResult {
  transcript: string;
  confidence: number;
  raw: unknown;
}

export interface RecognizeRequest {
  timeoutMs: number;
  language?: string;
}

export interface RecognizerProvider {
  readonly available: boolean;
  readonly detail: string;
  recognize(req: RecognizeRequest): Promise<SpeechRecognitionResult | null>;
}

export interface VoiceCommand {
  intent: string;
  confidence: number;
  raw: string;
  actions: { type: string; payload: Record<string, unknown> }[];
}