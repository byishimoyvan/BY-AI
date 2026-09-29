import { execFile } from 'child_process';

export interface TtsOptions {
  voice?: string;
  rate?: number;
  volume?: number;
}

export interface TtsResult {
  ok: boolean;
  detail: string;
}

function psQuote(s: string): string {
  const q = String.fromCharCode(39);
  return q + s.split(q).join(q + q) + q;
}

export function buildSpeakCommand(text: string, opts: TtsOptions = {}): string {
  const voice = opts.voice && opts.voice !== 'default'
    ? '$s.SelectVoice(' + psQuote(opts.voice) + '); '
    : '';
  const rate = Math.max(-10, Math.min(10, Math.round(opts.rate ?? 0)));
  const vol = Math.max(0, Math.min(100, Math.round(opts.volume ?? 100)));
  return [
    'Add-Type -AssemblyName System.Speech;',
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; ' + voice + '$s.Rate = ' + rate + '; $s.Volume = ' + vol + '; $s.Speak(' + psQuote(text) + ')',
  ].join(' ');
}

export function buildListVoicesCommand(): string {
  return 'Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name }';
}

export function buildProbeCommand(): string {
  return 'Add-Type -AssemblyName System.Speech; $n = (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices().Count; Write-Output $n';
}
function run(command: string, timeoutMs: number): Promise<{ err: Error | null; stdout: string }> {
  return new Promise((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      resolve({ err: err as Error | null, stdout: String(stdout) });
    });
  });
}

/**
 * TextToSpeechService: real, local, offline speech output through Windows
 * System.Speech. It never sends text to the internet, and when Windows has no
 * synthesiser installed it reports that instead of pretending to speak.
 */
export class TextToSpeechService {
  constructor(private timeoutMs = 60_000) {}

  /** Real probe of the Windows speech engine. */
  async available(): Promise<{ available: boolean; detail: string }> {
    const r = await run(buildProbeCommand(), this.timeoutMs);
    const n = parseInt(r.stdout.trim(), 10);
    if (r.err || isNaN(n) || n <= 0) {
      return { available: false, detail: 'Windows System.Speech is not available on this machine' };
    }
    return { available: true, detail: n + ' Windows voice(s) installed' };
  }

  async listVoices(): Promise<string[]> {
    const r = await run(buildListVoicesCommand(), this.timeoutMs);
    if (r.err) return [];
    return r.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  }

  /** Speaks text for real; returns an honest result. */
  async speak(text: string, opts: TtsOptions = {}): Promise<TtsResult> {
    const t = (text ?? String()).trim();
    if (!t) return { ok: false, detail: 'nothing to speak' };
    const r = await run(buildSpeakCommand(t, opts), this.timeoutMs);
    if (r.err) {
      return { ok: false, detail: 'speech failed: ' + r.err.message };
    }
    return { ok: true, detail: 'spoke ' + t.length + ' character(s) via Windows System.Speech' };
  }
}
