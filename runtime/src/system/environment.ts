import os from 'os';
import path from 'path';
import { SecretRedactor } from '@by-ai-lab/security';
import { EnvironmentInfo, EnvVarView } from './types';

/**
 * Environment information with mandatory redaction: every variable whose key
 * or value looks secret is reported as [REDACTED] so `byai system resources`
 * and friends never leak credentials to the terminal or audit log.
 */
export class EnvironmentService {
  constructor(private shell: string) {}

  async info(): Promise<EnvironmentInfo> {
    const vars: EnvVarView[] = [];
    for (const key of Object.keys(process.env).sort()) {
      const raw = process.env[key];
      if (raw === undefined) continue;
      const sensitive = SecretRedactor.isSensitiveKey(key);
      vars.push({
        key,
        value: sensitive ? '[REDACTED]' : SecretRedactor.redactString(raw),
        sensitive,
      });
    }

    const pathRaw = process.env.PATH ?? process.env.Path ?? '';
    return {
      platform: process.platform,
      release: os.release(),
      arch: os.arch(),
      hostname: os.hostname(),
      user: os.userInfo().username,
      cwd: process.cwd(),
      shell: this.shell,
      pid: process.pid,
      nodeVersion: process.version,
      pathList: pathRaw.split(path.delimiter).filter(Boolean),
      vars,
    };
  }
}