/**
 * Tiny energy-based voice-activity detection in pure TS (no native audio).
 * Operates on mono PCM int16 samples at a fixed sample rate.
 */
export class EnergyVad {
  constructor(
    private readonly sampleRate: number,
    private readonly frameSize = 512,
    private readonly noiseFloor = 0.004,
    private readonly speechVoltage = 0.02
  ) {}

  computeRms(frame: number[]): number {
    let sum = 0;
    for (const s of frame) sum += s * s;
    return Math.sqrt(sum / Math.max(1, frame.length));
  }

  isSpeech(frame: number[]): boolean {
    return this.computeRms(frame) >= this.noiseFloor;
  }

  /**
   * Splits raw int16 PCM into frames. Unknown-rate callers must scale to
   * float already; this helper accepts Int16Array and normalizes.
   */
  static toFrames(data: Int16Array, frameSize: number): number[][] {
    const frames: number[][] = [];
    for (let i = 0; i + frameSize <= data.length; i += frameSize) {
      const f: number[] = new Array(frameSize);
      for (let j = 0; j < frameSize; j++) f[j] = data[i + j] / 32768;
      frames.push(f);
    }
    return frames;
  }
}

/** Framewise silence summary for the mic-privacy indicator. */
export function summarizeActivity(rmsSeries: number[]): { speechFrames: number; totalFrames: number; level: 'silent' | 'quiet' | 'active' } {
  const speechFrames = rmsSeries.filter((r) => r >= 0.02).length;
  const totalFrames = rmsSeries.length;
  const level = speechFrames === 0 ? 'silent' : speechFrames / Math.max(1, totalFrames) > 0.5 ? 'active' : 'quiet';
  return { speechFrames, totalFrames, level };
}