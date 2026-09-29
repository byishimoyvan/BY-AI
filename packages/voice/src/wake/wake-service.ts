import fs from 'fs';
import net from 'net';
import path from 'path';
import { ClapDetector, ClapDetectorOptions } from './clap-detector';
import { MicrophoneCapture } from './microphone-capture';

/**
 * WakeService: the always-available background wake listener.
 *
 * It is a separate, lightweight process from the BY AI UI, so wake detection
 * keeps working while the window is closed, minimized, or hidden to the tray.
 * It answers one question only: "did the user just clap twice?" — and on yes,
 * it notifies the app through a local, authenticated-by-single-user IPC call.
 *
 * Honest boundaries:
 * - The wake detector NEVER requires the AI model. Ollama can be offline;
 *   claps still wake the app (Part 43 of the phase spec).
 * - No unauthenticated network server. IPC is a loopback-only named pipe.
 * - No raw audio is stored anywhere, ever. Only clap event log lines.
 */

export interface WakeServiceState {
  running: boolean;
  pid: number;
  startedAt: string;
  wakeMode: string;
  micDetail: string;
  clapCount: number;
  wakeCount: number;
  lastWakeAt: string | null;
}

export interface WakeServiceOptions {
  /** Workspace dir for state files and the clap event log. */
  stateDir: string;
  /** Fired on a REAL double clap (in-process consumers). */
  onWake?: (info: { at: string; intervalMs: number }) => void;
  wakeMode?: 'CLAP_WAKE';
  /** Tuning for the clap detector (calibration values). */
  clap?: ClapDetectorOptions;
}

/** Loopback-only IPC pipe used to ask the service for status / stop it. */
export const WAKE_IPC_PIPE = 'byai-wake-service';

const HEARTBEAT_MS = 5_000;

/** Is a wake service already alive? Cheap single-instance check. */
export function isWakeServiceRunning(): boolean {
  const state = readServiceState();
  if (!state) return false;
  const pidFile = state.pid;
  try {
    // Signal 0 tests liveness without side effects.
    process.kill(pidFile, 0);
    return true;
  } catch {
    return false;
  }
}

function stateFile(dir: string): string {
  return path.join(dir, 'wake-service.json');
}

function readServiceState(): WakeServiceState | null {
  try {
    const raw = fs.readFileSync(stateFile(path.dirname(stateFilePath())), 'utf-8');
    return JSON.parse(raw) as WakeServiceState;
  } catch {
    return null;
  }
}

function stateFilePath(): string {
  return path.join(process.env.BYAI_STATE_DIR ?? path.join(process.cwd(), 'workspace', 'temp'), 'wake-service.json');
}

/**
 * RunService: in-process wake engine used by the standalone service entry
 * AND by `byai wake test`. Feeds real mic frames to the ClapDetector and
 * emits wake events only from real detection.
 */
export class RunService {
  private capture: MicrophoneCapture | null = null;
  private detector: ClapDetector;
  private clapCount = 0;
  private wakeCount = 0;
  private lastWakeAt: string | null = null;
  private micDetail = 'not started';

  constructor(
    private opts: WakeServiceOptions,
    private log: (line: string) => void
  ) {
    this.detector = new ClapDetector({
      sampleRate: opts.clap?.sampleRate ?? 16_000,
      frameSize: opts.clap?.frameSize ?? 160,
      burstThreshold: opts.clap?.burstThreshold ?? 0.15,
      minGapMs: opts.clap?.minGapMs ?? 90,
    });
  }

  get status(): WakeServiceState {
    return {
      running: this.capture?.running === true,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      wakeMode: this.opts.wakeMode ?? 'CLAP_WAKE',
      micDetail: this.micDetail,
      clapCount: this.clapCount,
      wakeCount: this.wakeCount,
      lastWakeAt: this.lastWakeAt,
    };
  }

  /** Starts real capture; resolves with an honest result either way. */
  async start(): Promise<{ ok: boolean; detail: string }> {
    this.capture = new MicrophoneCapture({
      sampleRate: this.opts.clap?.sampleRate ?? 16_000,
      windowMs: 250,
      onChunk: (frame) => {
        // Detector consumes 160-sample frames at 16 kHz; split the 250 ms
        // window into detector-sized frames.
        const frameSize = this.detector.opts.frameSize ?? 160;
        for (let off = 0; off + frameSize <= frame.length; off += frameSize) {
          const sub = frame.subarray(off, off + frameSize);
          const events = this.detector.feed(sub);
          for (const e of events) {
            if (e.kind === 'clap') this.clapCount += 1;
            if (e.kind === 'double_clap') {
              this.clapCount += 1;
              this.wakeCount += 1;
              this.lastWakeAt = new Date().toISOString();
              const info = { at: this.lastWakeAt, intervalMs: Math.round(e.timestampMs) };
              this.log(`WAKE double_clap detected (hits=${e.hits}, t=${e.timestampMs}ms)`);
              this.opts.onWake?.(info);
            }
          }
        }
      },
      onLevel: (rms) => {
        // Level is only used for diagnostics logging; never stored as audio.
        if (rms > 0.5) this.log(`level spike rms=${rms.toFixed(3)}`);
      },
      onError: (msg) => this.log(`mic error: ${msg}`),
    });

    const started = await this.capture.start();
    this.micDetail = started.detail;
    if (!started.ok) {
      this.log(`wake service could not start capture: ${started.detail}`);
      return { ok: false, detail: started.detail };
    }
    this.log(`wake service listening (${started.detail})`);
    return { ok: true, detail: started.detail };
  }

  stop(): void {
    this.capture?.stop();
    this.capture = null;
    this.log('wake service stopped listening');
  }
}

/** Writes the liveness state used by isWakeServiceRunning() and doctor. */
export function writeServiceState(dir: string, state: WakeServiceState): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(stateFile(dir), JSON.stringify(state, null, 2), 'utf-8');
}

export { stateFile };

export interface DoubleClapTestResult {
  detected: boolean;
  at?: string;
  level?: number;
  micDetail: string;
}

/**
 * Listens for ONE real double clap through the real microphone. Used by
 * `byai wake test` and the desktop TEST WAKE button. Works with the AI fully
 * offline: only the microphone and the clap detector are involved.
 */
export async function listenForDoubleClap(
  timeoutMs: number,
  log?: (line: string) => void
): Promise<DoubleClapTestResult> {
  return new Promise<DoubleClapTestResult>((resolve) => {
    const detector = new ClapDetector({ sampleRate: 16_000, frameSize: 160 });
    const capture = new MicrophoneCapture({
      sampleRate: 16_000,
      windowMs: 250,
      onChunk: (frame) => {
        for (let off = 0; off + 160 <= frame.length; off += 160) {
          const events = detector.feed(frame.subarray(off, off + 160));
          for (const e of events) {
            if (e.kind === 'double_clap') {
              const at = new Date().toISOString();
              log?.(`double clap detected (t=${e.timestampMs}ms)`);
              finish({ detected: true, at, level: detector.rmsNow, micDetail: captureDetail });
            }
          }
        }
      },
      onLevel: (rms) => {
        lastLevel = rms;
        if (log && rms > 0.15) log(`level ${rms.toFixed(3)}`);
      },
      onError: (msg) => log?.(msg),
    });
    let captureDetail = 'capture not started';
    let lastLevel = 0;
    let finished = false;
    const finish = (result: DoubleClapTestResult): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      capture.stop();
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish({
        detected: false,
        level: lastLevel,
        micDetail: captureDetail + (capture.receivingAudio ? ' (audio was flowing)' : ' (no audio received)'),
      });
    }, timeoutMs);

    void capture.start().then((started) => {
      captureDetail = started.detail;
      if (!started.ok) {
        finish({ detected: false, micDetail: started.detail });
      } else {
        log?.('listening...');
      }
    });
  });
}
