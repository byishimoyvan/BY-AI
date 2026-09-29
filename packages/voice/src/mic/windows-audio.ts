import { execFile } from 'child_process';
import { MicrophoneDeviceInfo } from '../types';

/**
 * REAL Windows audio literals probe (read-only). Uses PowerShell to enumerate
 * capture devices via CIM. A microphone present on this machine is reported
 * truthfully; if enumeration returns nothing, BY AI reports no mic — it never
 * invents one.
 */
export function detectMicDevices(timeoutMs = 10_000): Promise<MicrophoneDeviceInfo | null> {
  const script = [
    "Get-CimInstance Win32_SoundDevice | Where-Object { $_.Status -eq 'OK' } | Select-Object -ExpandProperty Name",
  ].join(';');

  return new Promise((resolve) => {
    execFile(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          resolve({ available: false, detected: null, detail: 'PowerShell audio probe failed' });
          return;
        }
        const names = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.length > 0);
        if (names.length === 0) {
          resolve({ available: false, detected: null, detail: 'No capture device enumerated by Windows' });
          return;
        }
        resolve({ available: true, detected: names[0], detail: `${names.length} capture device(s) found` });
      }
    );
  });
}