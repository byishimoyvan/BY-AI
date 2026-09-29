import fs from 'fs';
import path from 'path';
import { DEFAULT_VOICE_SETTINGS, VoiceSettings } from './types';

/**
 * Voice settings persistence. Defaults are privacy-conservative: everything
 * off. Missing/corrupt files fall back to defaults — never invented values.
 */
export class VoiceConfig {
  private file: string;
  private cached: VoiceSettings | null = null;

  constructor(private dir: string) {
    this.file = path.join(dir, 'voice.json');
  }

  load(): VoiceSettings {
    if (this.cached) return this.cached;
    let parsed: Partial<VoiceSettings> = {};
    try {
      if (fs.existsSync(this.file)) {
        parsed = JSON.parse(fs.readFileSync(this.file, 'utf-8'));
      }
    } catch {
      parsed = {};
    }
    const merged: VoiceSettings = {
      ...DEFAULT_VOICE_SETTINGS,
      ...parsed,
      tts: { ...DEFAULT_VOICE_SETTINGS.tts, ...(parsed.tts ?? {}) },
      privacy: { ...DEFAULT_VOICE_SETTINGS.privacy, ...(parsed.privacy ?? {}) },
    };
    this.cached = merged;
    return merged;
  }

  save(settings: VoiceSettings): void {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(settings, null, 2), 'utf-8');
    this.cached = settings;
  }

  update(mutate: (s: VoiceSettings) => void): VoiceSettings {
    const next = this.load();
    mutate(next);
    this.save(next);
    return next;
  }
}