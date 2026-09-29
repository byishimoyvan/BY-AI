/**
 * Pure-TS double-clap detector over int16 PCM frames. It only processes frames
 * the caller deliberately feeds (it never opens a device by itself); a REAL
 * `double_clap` fires only when two actual energy bursts with a real quiet gap
 * in between are actually observed across those fed frames. Deterministic and
 * unit-testable with synthetic PCM. Nothing is recorded or stored.
 */
export interface ClapDetectorOptions {
  sampleRate: number;
  frameSize?: number;
  /**
   * Absolute RMS threshold for a burst. When undefined the detector ADAPTS:
   * it tracks the rolling noise floor and fires on any frame >= 4x floor
   * (with a hard minimum of 0.003 so digital silence never triggers).
   * This is what makes quiet laptop mics work (spec Part 22/23).
   */
  burstThreshold?: number;
  /** Adaptivity: burst = rms >= adaptFactor * noiseFloor. Default 4. */
  adaptFactor?: number;
  minGapMs?: number;
  /** Max burst-to-burst gap for a double clap (ms). Default 1500. */
  maxDoubleMs?: number;
}
export interface ClapEvent {
  kind: 'clap' | 'double_clap';
  timestampMs: number;
  hits: number;
}
export class ClapDetector {
  timeMs = 0;
  rmsNow = 0;
  inBurst = false;
  burstSinceMs = 0;
  quietMs = 0;
  firstBurstMs = 0;
  hits = 0;
  /** Rolling noise floor (RMS), tracked from quiet frames. */
  noiseFloor = 0;
  private floorInitialized = false;
  /** The threshold actually applied to the latest frame (diagnostics). */
  effectiveThreshold = 0;
  constructor(readonly opts: ClapDetectorOptions) {}
  reset(): void {
    this.timeMs = 0; this.rmsNow = 0; this.inBurst = false; this.burstSinceMs = 0;
    this.quietMs = 0; this.firstBurstMs = 0; this.hits = 0; this.noiseFloor = 0;
    this.floorInitialized = false;
  }
  private frameRms(frame: Int16Array): number {
    let sum = 0;
    for (let i = 0; i < frame.length; i++) {
      const v = frame[i] / 32768;
      sum += v * v;
    }
    return Math.sqrt(sum / Math.max(1, frame.length));
  }
  feed(frame: Int16Array): ClapEvent[] {
    const out: ClapEvent[] = [];
    const frameMs = ((this.opts.frameSize ?? 512) / this.opts.sampleRate) * 1000;
    this.timeMs += frameMs;
    this.rmsNow = this.frameRms(frame);

    const absolute = this.opts.burstThreshold;
    const adaptFactor = this.opts.adaptFactor ?? 4;
    const minFloor = 0.003; // digital silence guard
    // Track the noise floor ONLY from quiet-ish frames so claps do not drag
    // it up. The floor is initialized from the first QUIET frame — never from
    // a burst, or the first clap would teach the detector to ignore itself.
    if (absolute === undefined) {
      if (!this.floorInitialized) {
        if (this.rmsNow <= minFloor * 2) {
          this.noiseFloor = Math.max(this.rmsNow, minFloor * 0.5);
          this.floorInitialized = true;
        }
      } else if (this.rmsNow < Math.max(this.noiseFloor * 2, minFloor)) {
        this.noiseFloor = this.noiseFloor * 0.95 + this.rmsNow * 0.05;
      }
      this.effectiveThreshold = Math.max(minFloor, this.noiseFloor * adaptFactor);
    } else {
      this.effectiveThreshold = absolute;
    }

    const burst = this.rmsNow >= this.effectiveThreshold;
    if (burst) {
      if (!this.inBurst) {
        this.inBurst = true;
        this.burstSinceMs = this.timeMs;
        this.hits += 1;
        if (this.firstBurstMs === 0) this.firstBurstMs = this.timeMs;
      }
      this.quietMs = 0;
    } else {
      if (this.inBurst) this.inBurst = false;
      this.quietMs += frameMs;
    }
    if (this.hits >= 2 && this.firstBurstMs !== 0 && this.timeMs - this.firstBurstMs <= (this.opts.maxDoubleMs ?? 1500)) {
      if (this.quietMs >= (this.opts.minGapMs ?? 90) && !this.inBurst) {
        out.push({ kind: 'double_clap', timestampMs: this.timeMs, hits: this.hits });
        this.hits = 0;
        this.firstBurstMs = 0;
        this.quietMs = 0;
      }
    }
    return out;
  }
}

