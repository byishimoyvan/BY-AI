import { execFile } from 'child_process';
import {
  RecognizerProvider,
  RecognizeRequest,
  SpeechRecognitionResult,
} from '../types';

/**
 * REAL Windows STT probe (read-only): asks Windows how many Speech
 * Recognition engines are installed for System.Speech. An empty list means
 * BY AI cannot do speech-to-text on this machine right now — reported
 * truthfully instead of pretending.
 */
export function probeWindowsRecognizers(timeoutMs = 20_000): Promise<{ count: number; detail: string }> {
  const script = [
    "Add-Type -AssemblyName System.Speech",
    "$r = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()",
    "if ($r) { $r.Count } else { 0 }",
  ].join('; ');

  return new Promise((resolve) => {
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          resolve({ count: 0, detail: 'Windows speech recognition probe failed' });
          return;
        }
        const n = parseInt(stdout.trim().split(/\r?\n/).pop() ?? '0', 10);
        resolve({
          count: isNaN(n) ? 0 : n,
          detail:
            (isNaN(n) ? 0 : n) > 0
              ? `${n} Windows recognizer(s) installed`
              : 'No Windows Speech Recognition engines installed (needs a Windows Speech Recognition language pack)',
        });
      }
    );
  });
}

/**
 * Windows-native recognizer. Runs ONLY when Windows actually reports an
 * installed recognizer. Recognition is bounded by a timeout and returns null
 * on silence/unavailable rather than inventing a transcript.
 */
export class WindowsRecognizerProvider implements RecognizerProvider {
  readonly available: boolean;
  readonly detail: string;

  constructor(count: number, detail: string) {
    this.available = count > 0;
    this.detail = detail;
    this.count = count;
  }

  private count: number;

  async recognize(req: RecognizeRequest): Promise<SpeechRecognitionResult | null> {
    if (!this.available) return null;
    const script = [
      'Add-Type -AssemblyName System.Speech',
      "$r = New-Object System.Speech.Recognition.SpeechRecognitionEngine('en-US')",
      '$g = New-Object System.Speech.Recognition.Grammar',
      'try { $r.SetInputToDefaultAudioDevice(); $res = $r.Recognize() } catch { $res = $null }',
      'if ($res) { \"$($res.Text)|$($res.Confidence)\" } else { \"\" }',
    ].join('; ');

    return new Promise((resolve) => {
      execFile(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { timeout: req.timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
        (err, stdout) => {
          if (err) return resolve(null);
          const parts = stdout.trim().split(/\r?\n/).pop() ?? '';
          const [text, conf] = parts.split('|');
          if (!text) return resolve(null);
          return resolve({ transcript: text, confidence: parseFloat(conf ?? '0') || 0, raw: stdout });
        }
      );
    });
  }
}

/**
 * Honest local placeholder: wake-word spotting is behind a feature flag and NOT
 * enabled by default, so this provider reports unavailable with the reason.
 */
export class LocalRecognizerProvider implements RecognizerProvider {
  readonly available = false;
  readonly detail = 'Local recognizer exists behind BYAI_VOICE_FEATURE_WAKE_WORD flag; not enabled by default. Witness: no hidden recording is started without an explicit grant.';

  async recognize(): Promise<SpeechRecognitionResult | null> {
    return null;
  }
}

/** Selects the recognizer honestly from a real Windows probe. */
export async function createRecognizer(timeoutMs = 20_000): Promise<RecognizerProvider> {
  const probe = await probeWindowsRecognizers(timeoutMs);
  if (probe.count > 0) return new WindowsRecognizerProvider(probe.count, probe.detail);
  return new LocalRecognizerProvider();
}

export class SpeechRecognitionService {
  constructor(private provider: RecognizerProvider) {}

  get available(): boolean {
    return this.provider.available;
  }

  get detail(): string {
    return this.provider.detail;
  }

  async recognize(req: RecognizeRequest): Promise<SpeechRecognitionResult | null> {
    return this.provider.recognize(req);
  }

  async replace(): Promise<RecognizerProvider> {
    this.provider = await createRecognizer();
    return this.provider;
  }
}