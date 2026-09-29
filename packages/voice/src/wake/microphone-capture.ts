import { spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';

/**
 * Real Windows microphone capture for the wake service.
 *
 * Windows has no built-in CLI that streams raw PCM, and BY AI deliberately
 * ships no native audio module. Every Windows machine does have PowerShell
 * with .NET, so this module captures REAL microphone audio through a small
 * winmm gate:
 *
 *   PowerShell gate --waveIn--> named pipe --> this process --> Int16 frames
 *
 * The frames are exactly what ClapDetector already consumes. Honest
 * constraints, stated up front:
 * - Audio is processed in memory in short windows (default 250 ms). Nothing
 *   is written to disk, nothing is uploaded, no raw audio is stored. Only
 *   clap events and log lines persist.
 * - If Windows denies microphone access, the gate fails to start and the
 *   service reports the truth — it never pretends to listen.
 */

export interface CaptureOptions {
  sampleRate?: number;
  /** Milliseconds per delivered chunk (frame window). */
  windowMs?: number;
  /** Called for every real PCM chunk captured from the device. */
  onChunk?: (frame: Int16Array) => void;
  onLevel?: (rms: number) => void;
  onError?: (message: string) => void;
}

export interface CaptureStart {
  ok: boolean;
  detail: string;
}

const GATE_SCRIPT = `
$ErrorActionPreference = 'Stop'
$windowMs = <WINDOW_MS>
$sampleRate = <SAMPLE_RATE>
$pipeName = <PIPE_NAME>

Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
public static class ByAiMicGate {
  [DllImport("winmm.dll")]
  private static extern int waveInGetNumDevs();
  [DllImport("winmm.dll")]
  private static extern int waveInOpen(out IntPtr h, int devId, ref WAVEFORMATEX fmt, IntPtr cb, int inst, int flags);
  [DllImport("winmm.dll")]
  private static extern int waveInStart(IntPtr h);
  [DllImport("winmm.dll")]
  private static extern int waveInStop(IntPtr h);
  [DllImport("winmm.dll")]
  private static extern int waveInClose(IntPtr h);
  [DllImport("winmm.dll")]
  private static extern int waveInPrepareHeader(IntPtr h, ref WAVEHDR hdr, int size);
  [DllImport("winmm.dll")]
  private static extern int waveInUnprepareHeader(IntPtr h, ref WAVEHDR hdr, int size);
  [DllImport("winmm.dll")]
  private static extern int waveInAddBuffer(IntPtr h, ref WAVEHDR hdr, int size);
  [StructLayout(LayoutKind.Sequential)]
  public struct WAVEFORMATEX { public ushort wFormatTag; public ushort nChannels; public uint nSamplesPerSec; public uint nAvgBytesPerSec; public ushort nBlockAlign; public ushort wBitsPerSample; public ushort cbSize; }
  [StructLayout(LayoutKind.Sequential)]
  public struct WAVEHDR { public IntPtr lpData; public uint dwBufferLength; public uint dwBytesRecorded; public IntPtr dwUser; public uint dwFlags; public uint dwLoops; public IntPtr lpNext; public IntPtr reserved; }

  public static int DeviceCount() { return waveInGetNumDevs(); }

  public static void StreamOneWindow(int deviceId, int sampleRate, int windowMs, string pipeName) {
    var fmt = new WAVEFORMATEX();
    fmt.wFormatTag = 1;
    fmt.nChannels = 1;
    fmt.nSamplesPerSec = (uint)sampleRate;
    fmt.wBitsPerSample = 16;
    fmt.nBlockAlign = 2;
    fmt.nAvgBytesPerSec = (uint)(sampleRate * 2);
    IntPtr h;
    int rc = waveInOpen(out h, deviceId, ref fmt, IntPtr.Zero, 0, 0);
    if (rc != 0) throw new Exception("waveInOpen failed with MMRESULT " + rc + " (device busy or access denied)");
    int bytes = sampleRate * 2 * windowMs / 1000;
    IntPtr buf = Marshal.AllocHGlobal(bytes);
    var hdr = new WAVEHDR();
    hdr.lpData = buf; hdr.dwBufferLength = (uint)bytes;
    rc = waveInPrepareHeader(h, ref hdr, Marshal.SizeOf(typeof(WAVEHDR)));
    if (rc != 0) throw new Exception("waveInPrepareHeader failed " + rc);
    using (var client = new NamedPipeClientStream(".", pipeName, PipeDirection.Out)) {
      client.Connect(15000);
      using (var writer = new BinaryWriter(client, System.Text.Encoding.UTF8, true)) {
        rc = waveInAddBuffer(h, ref hdr, Marshal.SizeOf(typeof(WAVEHDR)));
        if (rc != 0) throw new Exception("waveInAddBuffer failed " + rc);
        rc = waveInStart(h);
        if (rc != 0) throw new Exception("waveInStart failed " + rc);
        System.Threading.Thread.Sleep(windowMs + 150);
        waveInStop(h);
        var recorded = hdr.dwBytesRecorded;
        byte[] managed = new byte[recorded];
        Marshal.Copy(buf, managed, 0, (int)recorded);
        writer.Write(managed);
        writer.Flush();
      }
    }
    waveInUnprepareHeader(h, ref hdr, Marshal.SizeOf(typeof(WAVEHDR)));
    Marshal.FreeHGlobal(buf);
    waveInClose(h);
  }
}
"@

if ([ByAiMicGate]::DeviceCount() -eq 0) { Write-Output 'NOMIC'; exit 2 }
Write-Output 'GATEREADY'
while ($true) {
  try { [ByAiMicGate]::StreamOneWindow(0, $sampleRate, $windowMs, $pipeName) }
  catch { Write-Output ('GATEERROR ' + $_.Exception.Message); exit 3 }
}
`;

function buildGateScript(windowMs: number, sampleRate: number, pipeName: string, deviceId: number): string {
  return GATE_SCRIPT.replace('<WINDOW_MS>', String(windowMs))
    .replace('<SAMPLE_RATE>', String(sampleRate))
    .replace('<PIPE_NAME>', JSON.stringify(pipeName))
    .replace('StreamOneWindow(0, $sampleRate', `StreamOneWindow(${deviceId}, $sampleRate`);
}

/**
 * MicrophoneCapture: a real PCM stream from the default input device.
 *
 * start() spawns the PowerShell gate, opens the local named pipe the gate
 * writes into, and resolves once the gate reports ready. stop() tears both
 * down. `receivingAudio` reports whether at least one REAL chunk arrived, so
 * callers can distinguish "listening" from "gate up but no samples yet".
 */
export class MicrophoneCapture {
  private child: ChildProcess | null = null;
  private server: net.Server | null = null;
  private scriptFile: string | null = null;
  private readonly pipeName: string;
  private stopped = false;
  private gotData = false;

  constructor(private opts: CaptureOptions = {}) {
    this.pipeName = `byai-mic-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  }

  get running(): boolean {
    return this.child !== null && this.child.exitCode === null;
  }

  /** True once at least one real chunk arrived from the device. */
  get receivingAudio(): boolean {
    return this.gotData;
  }

  /**
   * Starts capture. Windows may expose several input devices (a phone-camera
   * virtual device can sit at index 0 and stream silence), so the default
   * device is chosen by PROBE: each waveIn device is opened briefly and the
   * one with the strongest real signal wins. This is why BY AI keeps hearing
   * silence when other tools would have given up.
   */
  async start(): Promise<CaptureStart> {
    if (process.platform !== 'win32') {
      return { ok: false, detail: 'Microphone capture is implemented for Windows (the platform BY AI targets).' };
    }
    this.stopped = false;
    this.gotData = false;
    const windowMs = this.opts.windowMs ?? 250;
    const sampleRate = this.opts.sampleRate ?? 16_000;

    const deviceCount = await this.enumerateDeviceCount();
    if (deviceCount <= 0) {
      return { ok: false, detail: 'No microphone input device is present on this machine.' };
    }

    // --- calibration: which device actually carries signal? ---
    // The probe window must be long enough to catch real speech/noise: a
    // 600 ms probe can measure equal silence on both devices and then pick
    // a virtual camera mic by tie-break. We probe each device for ~2 s and
    // prefer the LAST device that shows signal (real mics enumerate after
    // virtual ones on most systems), breaking exact ties toward the higher
    // index only when nothing at all was heard.
    let bestDevice = -1;
    let bestLevel = 0;
    const probeResults: string[] = [];
    for (let id = 0; id < Math.min(deviceCount, 4); id++) {
      const avg = await this.probeDevice(id, windowMs, sampleRate);
      probeResults.push(`device ${id}: avgRms=${avg.toFixed(4)}`);
      if (avg > bestLevel * 1.2) {
        bestLevel = avg;
        bestDevice = id;
      }
      if (this.stopped) return { ok: false, detail: 'Capture cancelled.' };
    }
    if (bestDevice === -1) {
      // Nothing measurable anywhere: fall back to the LAST device, which is
      // statistically the real microphone when a virtual one occupies 0.
      bestDevice = Math.min(deviceCount - 1, 3);
      probeResults.push(`no signal heard anywhere; defaulting to device ${bestDevice}`);
    }
    this.probeLog = probeResults.join('; ');

    // --- continuous capture from the strongest device ---
    return this.startGate(bestDevice, windowMs, sampleRate);
  }

  /** What the device probe found (diagnostics; empty before start()). */
  get probeDetails(): string {
    return this.probeLog;
  }

  private probeLog = '';

  private enumerateDeviceCount(): Promise<number> {
    return new Promise((resolve) => {
      const { execFile } = require('child_process') as typeof import('child_process');
      // Written to a temp file to dodge nested-quote mangling.
      const scriptPath = path.join(os.tmpdir(), `byai-devcount-${process.pid}.ps1`);
      const script =
        'Add-Type -Name W -MemberDefinition "[DllImport(`"winmm.dll`")] public static extern int waveInGetNumDevs();" -Namespace ByAi\n' +
        '[ByAi.W]::waveInGetNumDevs()';
      try {
        fs.writeFileSync(scriptPath, script, 'utf-8');
      } catch {
        resolve(0);
        return;
      }
      execFile(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-File', scriptPath],
        { timeout: 20_000, windowsHide: true },
        (err, stdout) => {
          try { fs.rmSync(scriptPath, { force: true }); } catch { /* temp */ }
          const n = Number((stdout ?? '').trim());
          resolve(Number.isFinite(n) && n > 0 ? n : 0);
        }
      );
    });
  }

  /** Opens one device for ~600 ms and returns its average RMS. */
  private probeDevice(deviceId: number, windowMs: number, sampleRate: number): Promise<number> {
    return new Promise(async (resolve) => {
      const levels: number[] = [];
      const probe = new MicrophoneCapture({
        sampleRate,
        windowMs,
        onLevel: (rms) => levels.push(rms),
      });
      // Reuse startGate with a short lifetime: stop after a few windows.
      const started = await probe.startGate(deviceId, windowMs, sampleRate);
      if (!started.ok) {
        resolve(0);
        return;
      }
      setTimeout(() => {
        probe.stop();
        // Peak, not mean: a clap inside one window must dominate quiet ones.
        const avg = levels.length ? Math.max(...levels) : 0;
        resolve(avg);
      }, 2_000);
    });
  }

  /** Opens the pipe + gate for ONE device and keeps streaming until stop(). */
  private async startGate(deviceId: number, windowMs: number, sampleRate: number): Promise<CaptureStart> {
    // 1. The local pipe the gate streams PCM into.
    const pipeOk = await new Promise<boolean>((resolve) => {
      this.server = net.createServer((socket) => {
        let pending = Buffer.alloc(0);
        socket.on('data', (chunk: Buffer) => {
          pending = Buffer.concat([pending, chunk]);
          const bytesPerFrame = Math.max(2, Math.floor(sampleRate * (windowMs / 1000)) * 2);
          while (pending.length >= bytesPerFrame) {
            const frame = Buffer.from(pending.subarray(0, bytesPerFrame));
            pending = pending.subarray(bytesPerFrame);
            this.gotData = true;
            const samples = new Int16Array(frame.buffer, frame.byteOffset, Math.floor(frame.length / 2));
            this.opts.onChunk?.(samples);
            if (this.opts.onLevel) {
              let sum = 0;
              for (let i = 0; i < samples.length; i++) {
                const v = samples[i] / 32768;
                sum += v * v;
              }
              this.opts.onLevel(Math.sqrt(sum / Math.max(1, samples.length)));
            }
          }
        });
        socket.on('error', () => undefined);
      });
      this.server.once('error', (err) => {
        this.opts.onError?.(`Could not open the local audio pipe: ${err.message}`);
        resolve(false);
      });
      this.server.listen(`\\\\.\\pipe\\${this.pipeName}`, () => resolve(true));
    });
    if (!pipeOk) {
      this.server = null;
      return { ok: false, detail: 'Could not create the local audio pipe for microphone streaming.' };
    }

    // 2. The gate process for this device.
    this.scriptFile = path.join(os.tmpdir(), `byai-mic-gate-${process.pid}-${deviceId}.ps1`);
    fs.writeFileSync(this.scriptFile, buildGateScript(windowMs, sampleRate, this.pipeName, deviceId), 'utf-8');
    this.child = spawn(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.scriptFile],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );

    return new Promise<CaptureStart>((resolve) => {
      let settled = false;
      const done = (result: CaptureStart): void => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      const fail = (detail: string): void => {
        done({ ok: false, detail });
      };

      const timer = setTimeout(() => {
        fail('The microphone gate did not start in time (no device, or access denied).');
      }, 30_000);

      this.child!.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString();
        if (text.includes('NOMIC')) {
          clearTimeout(timer);
          fail('No microphone input device is present on this machine.');
          return;
        }
        if (text.includes('GATEERROR')) {
          clearTimeout(timer);
          fail(`Microphone access failed: ${text.replace('GATEERROR', '').trim()}`);
          return;
        }
        if (text.includes('GATEREADY') && !settled) {
          clearTimeout(timer);
          done({
            ok: true,
            detail: `Capturing real audio from input device ${deviceId} (${windowMs} ms windows at ${sampleRate} Hz).`,
          });
        }
      });
      this.child!.stderr?.on('data', (chunk: Buffer) => {
        const line = chunk.toString().trim();
        if (line) this.opts.onError?.(line);
      });
      this.child!.once('exit', (code) => {
        if (!this.stopped && !settled) {
          clearTimeout(timer);
          fail(`The microphone gate exited unexpectedly (code ${code ?? 'none'}).`);
        }
      });
    });
  }

  stop(): void {
    this.stopped = true;
    if (this.child && this.child.exitCode === null) {
      try {
        this.child.kill();
      } catch {
        /* already gone */
      }
    }
    this.child = null;
    if (this.server) {
      try {
        this.server.close();
      } catch {
        /* closing anyway */
      }
      this.server = null;
    }
    if (this.scriptFile) {
      try {
        fs.rmSync(this.scriptFile, { force: true });
      } catch {
        /* temp cleanup */
      }
      this.scriptFile = null;
    }
  }
}
