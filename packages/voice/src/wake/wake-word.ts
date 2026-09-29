import { WakeMode } from '../types';

export interface WakeWordMatch {
  matched: boolean;
  wakeWord: string;
  detail: string;
}

export interface WakeWordProvider {
  readonly available: boolean;
  readonly detail: string;
  /** Real check: does this ACTUAL transcript contain the wake word? */
  match(transcript: string): WakeWordMatch;
}

export const DEFAULT_WAKE_WORD = 'hey by';

/**
 * Local, offline wake-word matcher. It only ever sees transcripts the user
 * already had recognised; it never records, never uploads, and never fakes a
 * match: a wake fires ONLY when a real transcript really contains the word.
 */
export class LocalWakeWordProvider implements WakeWordProvider {
  readonly available = true;
  readonly detail = 'Local, offline wake-word matcher (real transcript match only).';

  constructor(readonly wakeWord: string = DEFAULT_WAKE_WORD) {}

  match(transcript: string): WakeWordMatch {
    const t = (transcript ?? '').trim().toLowerCase();
    const w = (this.wakeWord ?? '').trim().toLowerCase();
    if (!w) {
      return { matched: false, wakeWord: w, detail: 'no wake word configured -> nothing can wake' };
    }
    if (t.indexOf(w) === 0) {
      return { matched: true, wakeWord: w, detail: 'transcript starts with "' + w + '"' };
    }
    return { matched: false, wakeWord: w, detail: 'transcript "' + (t || '(empty)') + '" does not contain the wake word "' + w + '"' };
  }
}

/**
 * Honest placeholder for a future platform wake-word engine (Windows Speech
 * SDK). Not available: it reports so rather than pretending to listen.
 */
export class PlatformWakeWordProvider implements WakeWordProvider {
  readonly available = false;
  readonly detail = 'Platform wake-word engine (Windows Speech SDK) not wired; use LocalWakeWordProvider or CLAP_WAKE.';

  match(): WakeWordMatch {
    return { matched: false, wakeWord: '(none)', detail: this.detail };
  }
}

export function resolveWakeWordProvider(mode: WakeMode, wakeWord: string): WakeWordProvider {
  if (mode === 'OFF' || mode === 'CLAP_WAKE') {
    return new LocalWakeWordProvider(wakeWord);
  }
  return new LocalWakeWordProvider(wakeWord);
}

