import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import https from 'https';
import os from 'os';
import path from 'path';
import { MAX_INSTALLER_BYTES, OLLAMA_SILENT_ARGS, OLLAMA_WINDOWS_INSTALLER_URL } from './defaults';
import { DownloadProgress } from './types';

const MAX_REDIRECTS = 5;
const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;

export interface DownloadOptions {
  url?: string;
  /** Where to put the file. Defaults to a temp dir. */
  dir?: string;
  fileName?: string;
  onProgress?: (progress: DownloadProgress) => void;
  onLog?: (line: string) => void;
  signal?: AbortSignal;
}

export interface DownloadResult {
  filePath: string;
  bytes: number;
}

function request(
  url: string,
  redirectsLeft: number,
  onResponse: (res: import('http').IncomingMessage) => void,
  onError: (err: Error) => void
): void {
  const req = https.get(
    url,
    { timeout: DEFAULT_CONNECT_TIMEOUT_MS, headers: { 'User-Agent': 'BY-AI-LAB/1.0' } },
    (res) => {
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (status >= 300 && status < 400 && location) {
        res.resume();
        if (redirectsLeft <= 0) {
          onError(new Error('The download redirected too many times.'));
          return;
        }
        request(new URL(location, url).toString(), redirectsLeft - 1, onResponse, onError);
        return;
      }
      if (status !== 200) {
        res.resume();
        onError(new Error(`The download failed with HTTP ${status} from ${url}.`));
        return;
      }
      onResponse(res);
    }
  );
  req.on('timeout', () => req.destroy(new Error('The download timed out.')));
  req.on('error', (err) => onError(err instanceof Error ? err : new Error(String(err))));
}

/**
 * Downloads the runtime installer, reporting the server's real byte counts.
 *
 * The file is large (over a gigabyte), so this is always explicit, always
 * cancellable, and always reports the true total rather than a guess.
 */
export function downloadInstaller(options: DownloadOptions = {}): Promise<DownloadResult> {
  const url = options.url ?? OLLAMA_WINDOWS_INSTALLER_URL;
  const dir = options.dir ?? os.tmpdir();
  const fileName = options.fileName ?? 'BYAI-OllamaSetup.exe';
  const filePath = path.join(dir, fileName);

  return new Promise<DownloadResult>((resolve, reject) => {
    fs.mkdirSync(dir, { recursive: true });

    request(
      url,
      MAX_REDIRECTS,
      (res) => {
        const announced = Number(res.headers['content-length'] ?? 0);
        const totalBytes = announced > 0 ? announced : undefined;
        if (totalBytes && totalBytes > MAX_INSTALLER_BYTES) {
          res.resume();
          reject(
            new Error(
              `That download is ${(totalBytes / 1024 ** 3).toFixed(1)} GB, larger than the ${(
                MAX_INSTALLER_BYTES / 1024 ** 3
              ).toFixed(0)} GB limit BY AI allows.`
            )
          );
          return;
        }

        const tempPath = `${filePath}.part`;
        const out = fs.createWriteStream(tempPath);
        let received = 0;
        let settled = false;

        const cleanupPartial = (): void => {
          try {
            fs.unlinkSync(tempPath);
          } catch {
            /* nothing to clean */
          }
        };

        const fail = (err: Error): void => {
          if (settled) return;
          settled = true;
          out.destroy();
          cleanupPartial();
          options.onProgress?.({ receivedBytes: received, totalBytes, done: true, error: err.message });
          reject(err);
        };

        options.onProgress?.({ receivedBytes: 0, totalBytes, done: false, percent: 0 });

        res.on('data', (chunk: Buffer) => {
          if (options.signal?.aborted) {
            res.destroy();
            fail(new Error('The download was cancelled.'));
            return;
          }
          received += chunk.length;
          if (totalBytes && received > MAX_INSTALLER_BYTES) {
            res.destroy();
            fail(new Error('The download exceeded the size limit.'));
            return;
          }
          options.onProgress?.({
            receivedBytes: received,
            totalBytes,
            done: false,
            percent: totalBytes ? Math.min(100, (received / totalBytes) * 100) : undefined,
          });
        });

        res.on('error', fail);
        out.on('error', fail);

        out.on('finish', () => {
          if (settled) return;
          // A truncated download would fail confusingly at install time, so we
          // check the byte count ourselves when the server told us one.
          if (totalBytes && received !== totalBytes) {
            fail(new Error(`The download finished early (${received} of ${totalBytes} bytes).`));
            return;
          }
          settled = true;
          try {
            fs.renameSync(tempPath, filePath);
          } catch (err) {
            reject(new Error(`Could not save the download: ${err instanceof Error ? err.message : String(err)}`));
            return;
          }
          options.onProgress?.({ receivedBytes: received, totalBytes, done: true, percent: 100 });
          options.onLog?.(`Downloaded ${(received / 1024 ** 2).toFixed(0)} MB to ${filePath}`);
          resolve({ filePath, bytes: received });
        });

        res.pipe(out);
      },
      (err) => {
        options.onProgress?.({ receivedBytes: 0, done: true, error: err.message });
        reject(err);
      }
    );
  });
}

export interface RunInstallerOptions {
  filePath: string;
  args?: string[];
  timeoutMs?: number;
  onLog?: (line: string) => void;
}

/**
 * Runs the downloaded installer silently and waits for it to finish.
 *
 * Exit code 0 is not assumed to mean success: the caller re-checks that the
 * executable actually appeared, because an installer can report success and
 * still leave nothing behind.
 *
 * Windows note: NSIS installers ignore `/S` when the process is spawned
 * WITHOUT a real console in some environments (a GUI-subsystem parent leaves
 * the silent flag unevaluated), which pops an interactive Setup window that
 * then waits forever. Launching through PowerShell `Start-Process -Wait`
 * with the argument list keeps the silent install genuinely silent AND
 * bounded by our own timeout, and returns the real exit code.
 */
export function runInstaller(options: RunInstallerOptions): Promise<number> {
  return new Promise((resolve, reject) => {
    if (process.platform !== 'win32') {
      // Non-Windows callers use the direct spawn path (used by tests on POSIX).
      const child: ChildProcess = spawn(options.filePath, options.args ?? OLLAMA_SILENT_ARGS, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: false,
      });
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* ignore */ }
        reject(new Error('The installer did not finish in time and was stopped.'));
      }, options.timeoutMs ?? 15 * 60_000);
      child.on('error', (err) => { clearTimeout(timer); reject(new Error(`The installer could not start: ${err.message}`)); });
      child.on('exit', (code) => { clearTimeout(timer); resolve(code ?? 0); });
      return;
    }

    const psQuote = (s: string): string => `'${s.replace(/'/g, "''")}'`;
    const exe = psQuote(options.filePath);
    const argList = (options.args ?? OLLAMA_SILENT_ARGS).map(psQuote).join(', ');
    const script =
      `$p = Start-Process -FilePath ${exe} -ArgumentList @(${argList}) -Wait -PassThru -WindowStyle Hidden; ` +
      `Write-Output $p.ExitCode`;

    const child: ChildProcess = spawn(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    );

    let installerExit: number | undefined;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error('The installer did not finish in time and was stopped.'));
    }, options.timeoutMs ?? 30 * 60_000);

    const relay = (chunk: Buffer): void => {
      const text = chunk.toString();
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const asNumber = Number(trimmed);
        if (Number.isFinite(asNumber)) installerExit = asNumber;
        else options.onLog?.(trimmed);
      }
    };
    child.stdout?.on('data', relay);
    child.stderr?.on('data', relay);

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`The installer could not start: ${err.message}`));
    });

    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Prefer the installer's own exit code (printed by Start-Process); the
      // powershell wrapper's code is only the fallback.
      resolve(installerExit ?? code ?? 0);
    });
  });
}

/** Best-effort delete of the multi-gigabyte installer. */
export function removeInstaller(filePath: string): boolean {
  try {
    fs.unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
}
