import fs from 'fs';
import path from 'path';
import { SecretRedactor } from '@by-ai-lab/security';

export type LogStream = 'runtime' | 'agent' | 'security' | 'tasks';

export type LogLevel = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG';

export interface LoggerOptions {
  maxLogSize: number;
  maxLogFiles: number;
  retentionDays: number;
}

/**
 * Structured, rotating file logger. Every line is passed through the shared
 * SecretRedactor so passwords, tokens and API keys never reach the log files.
 */
export class RuntimeLogger {
  constructor(
    private dir: string,
    private opts: LoggerOptions
  ) {}

  startup() {
    fs.mkdirSync(this.dir, { recursive: true });
    this.purgeExpired();
  }

  log(stream: LogStream, level: LogLevel, message: string, meta?: unknown) {
    const line = [
      `[${new Date().toISOString()}]`,
      `[${level}]`,
      stream.toUpperCase(),
      message,
      meta === undefined ? '' : ` ${JSON.stringify(SecretRedactor.redact(meta))}`,
    ].join(' ');

    const safeLine = SecretRedactor.redactString(line) + '\n';
    this.append(stream, safeLine);
  }

  runtime(msg: string, meta?: unknown) {
    this.log('runtime', 'INFO', msg, meta);
  }
  agent(msg: string, meta?: unknown) {
    this.log('agent', 'INFO', msg, meta);
  }
  security(msg: string, meta?: unknown) {
    this.log('security', 'INFO', msg, meta);
  }
  tasks(msg: string, meta?: unknown) {
    this.log('tasks', 'INFO', msg, meta);
  }
  warn(stream: LogStream, msg: string, meta?: unknown) {
    this.log(stream, 'WARN', msg, meta);
  }
  error(stream: LogStream, msg: string, meta?: unknown) {
    this.log(stream, 'ERROR', msg, meta);
  }

  private fileFor(stream: LogStream): string {
    return path.join(this.dir, `${stream}.log`);
  }

  private append(stream: LogStream, line: string) {
    const file = this.fileFor(stream);
    fs.mkdirSync(this.dir, { recursive: true });
    this.rotateIfNeeded(file);
    try {
      fs.appendFileSync(file, line, 'utf-8');
    } catch {
      // logging must never crash the runtime
    }
  }

  private rotateIfNeeded(file: string) {
    try {
      const stat = fs.statSync(file);
      if (stat.size >= this.opts.maxLogSize) {
        // shift .N -> .N+1, oldest dropped
        for (let i = this.opts.maxLogFiles - 1; i >= 1; i--) {
          const src = `${file}.${i}`;
          const dst = `${file}.${i + 1}`;
          if (fs.existsSync(src)) fs.renameSync(src, dst);
        }
        fs.copyFileSync(file, `${file}.1`);
        fs.truncateSync(file, 0);
      }
    } catch {
      // file may not exist yet
    }
  }

  private purgeExpired() {
    try {
      const cutoff = Date.now() - this.opts.retentionDays * 24 * 60 * 60 * 1000;
      const entries = fs.readdirSync(this.dir);
      for (const name of entries) {
        const full = path.join(this.dir, name);
        try {
          const stat = fs.statSync(full);
          if (stat.isFile() && stat.mtimeMs < cutoff) fs.unlinkSync(full);
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }
}

export function createLogger(logsDir: string, opts?: Partial<LoggerOptions>): RuntimeLogger {
  return new RuntimeLogger(logsDir, {
    maxLogSize: opts?.maxLogSize ?? 10 * 1024 * 1024,
    maxLogFiles: opts?.maxLogFiles ?? 5,
    retentionDays: opts?.retentionDays ?? 14,
  });
}