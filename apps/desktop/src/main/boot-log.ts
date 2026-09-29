export type BootLevel = 'info' | 'warn' | 'error';

export interface BootLine {
  level: BootLevel;
  text: string;
  at: string;
}

const MAX_LINES = 200;

/**
 * Startup log for the desktop shell. The window can render before the runtime
 * finishes booting, so this buffer is what the first paint shows. Nothing here
 * is fabricated: every line is written by the code that actually ran.
 */
const lines: BootLine[] = [];

let logFile: string | null = null;

/**
 * Mirrors the boot log to a real file.
 *
 * On Windows an Electron main process is a GUI-subsystem app, so `console.log`
 * is never attached to a terminal: when something goes wrong there is normally
 * no way to see why. The desktop log therefore always goes to disk as well,
 * where Support/Diagnostics (and the user) can read it without PowerShell.
 */
function appendToFile(line: BootLine): void {
  try {
    if (logFile === null) {
      const fs = require('fs') as typeof import('fs');
      const path = require('path') as typeof import('path');
      const { WORKSPACE_ROOT } = require('./env') as typeof import('./env');
      fs.mkdirSync(path.join(WORKSPACE_ROOT, 'logs'), { recursive: true });
      logFile = path.join(WORKSPACE_ROOT, 'logs', 'desktop.log');
    }
    const fs = require('fs') as typeof import('fs');
    const size = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0;
    if (size > 2 * 1024 * 1024) fs.writeFileSync(logFile, '');
    fs.appendFileSync(logFile, `${line.at} [${line.level}] ${line.text}\n`, 'utf-8');
  } catch {
    /* logging must never break startup */
  }
}

export function pushBootLog(level: BootLevel, text: string): void {
  const line: BootLine = { level, text, at: new Date().toISOString() };
  lines.push(line);
  if (lines.length > MAX_LINES) lines.shift();
  const tag = level === 'error' ? '[desktop][error]' : level === 'warn' ? '[desktop][warn]' : '[desktop]';
  if (level === 'error') console.error(`${tag} ${text}`);
  else console.log(`${tag} ${text}`);
  appendToFile(line);
}

export function bootLogFile(): string | null {
  appendToFile({ level: 'info', text: 'desktop.log path resolved', at: new Date().toISOString() });
  return logFile;
}

export function bootLog(): BootLine[] {
  return lines.slice();
}
