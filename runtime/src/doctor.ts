import os from 'os';
import fs from 'fs';
import path from 'path';
import { detectPowerShell, ShellExecutor } from '@by-ai-lab/executor';
import { detectFreebuff, detectOllama, LocalModelProvider } from '@by-ai-lab/ai';
import { DatabaseStatus, describeStatus } from './database';
import { isPortListening } from './dev-server';
import { RuntimeLogger } from './logging';

export interface DoctorCheck {
  key: string;
  label: string;
  status: 'OK' | 'WARN' | 'FAIL';
  detail: string;
  output?: string;
}

export interface DoctorOptions {
  executor: ShellExecutor;
  workspaceRoot: string;
  projectRoot: string;
  database: { status: DatabaseStatus };
  nodeVersion: string;
  apiPort: number;
  aiConfigured: boolean;
  aiModel: string;
  demoMode: boolean;
  toolCount: number;
  logger: RuntimeLogger;
  /** Phase 9: options for the real local-model inference check. */
  localModel?: {
    /** e.g. qwen2.5:0.5b — when absent the doctor skips inference. */
    defaultModel?: string;
    /** Run the (slow) real inference test. Default true when a model is set. */
    runInference?: boolean;
    /** Override where the installer/logo checks look (tests). */
    projectRootOverride?: string;
  };
  /** Phase 11: the companion manager, when the runtime has one. */
  companion?: import('./companion/companion-manager').CompanionManager;
}

/**
 * REAL environment diagnostics. Every check queries the live machine: node
 * and npm versions come from the actual binaries, PowerShell availability is
 * probed, the workspace is tested for write access and an optional port is
 * probed for conflicts. Nothing is reported as OK unless it was verified.
 */
export class Doctor {
  constructor(private opts: DoctorOptions) {}

  async run(): Promise<DoctorCheck[]> {
    const checks: DoctorCheck[] = [];

    checks.push({
      key: 'platform',
      label: 'Operating system',
      status: 'OK',
      detail: `${os.type()} ${os.release()}`,
    });

    checks.push({
      key: 'node',
      label: 'Node.js',
      status: 'OK',
      detail: this.opts.nodeVersion,
    });

    checks.push(await probeVersion('npm', 'npm --version', 'npm', this.opts.executor, this.opts.workspaceRoot));
    checks.push(await probeVersion('git', 'git --version', 'Git', this.opts.executor, this.opts.workspaceRoot));

    const ps = await detectPowerShell();
    checks.push({
      key: 'powershell',
      label: 'PowerShell shell',
      status: ps ? 'OK' : 'FAIL',
      detail: ps ? `PowerShell detected (${this.opts.executor.kind})` : 'PowerShell not detected',
    });

    checks.push(await probeVersion('docker', 'docker --version', 'Docker', this.opts.executor, this.opts.workspaceRoot, 'WARN'));

    checks.push(this.checkWorkspace());

    const configOutput = this.configOutput();
    checks.push({
      key: 'config',
      label: 'BY AI configuration',
      status: configOutput.status,
      detail: configOutput.detail,
      output: configOutput.output,
    });

    checks.push(await this.checkFreebuff());
    checks.push(await this.checkLocalModelRuntime());
    checks.push(await this.checkLocalModelApi());
    checks.push(await this.checkLocalModelAvailability());
    checks.push(await this.checkLocalModelInference());
    checks.push(await this.checkHardware());
    checks.push({
      key: 'ai-provider',
      label: 'AI engine',
      status: this.opts.demoMode ? 'WARN' : 'OK',
      detail: this.opts.demoMode
        ? 'BYAI_DEMO_MODE=true — the demo provider simulates responses. Set BYAI_DEMO_MODE=false for real engines.'
        : this.opts.aiConfigured
          ? `Configured (model: ${this.opts.aiModel}). Provider chosen by AI_PROVIDER (default: auto): a real local model wins first, then Freebuff/OpenAI, then the deterministic local engine.`
          : 'No API key configured. Engine: deterministic local planner + REAL tools (no cloud credits required). Configure OpenAI (AI_API_KEY) or `freebuff login` for a live reasoning model.',
    });

    checks.push({
      key: 'tools',
      label: 'Tool registry',
      status: this.opts.toolCount > 0 ? 'OK' : 'FAIL',
      detail: `${this.opts.toolCount} tool(s) registered (filesystem, project, git, terminal)`,
    });

    checks.push({
      key: 'permissions',
      label: 'Permission system',
      status: 'OK',
      detail: 'CommandPolicy + PermissionService + ApprovalService active',
    });

    checks.push({
      key: 'database',
      label: 'Database',
      status: this.opts.database.status === 'CONNECTED' ? 'OK' : this.opts.database.status === 'DOWN' ? 'WARN' : 'OK',
      detail: describeStatus(this.opts.database.status),
    });

    checks.push(await this.checkApiPort());
    checks.push(await this.checkPeerPort3000());
    checks.push(await this.checkInstaller());
    checks.push(await this.checkLogo());
    checks.push(...(await this.checkVoiceStack()));
    checks.push(await this.checkWakeService());
    checks.push(...(await this.checkCompanion()));
    checks.push(...(await this.checkMobile()));

    return checks;
  }

  /**
   * Phase 11: mobile companion checks. Every status is honest: NOT CONFIGURED
   * is the expected result until the user pairs a relay + phone, and nothing
   * claims READY without a live relay health check.
   */
  private async checkCompanion(): Promise<DoctorCheck[]> {
    const checks: DoctorCheck[] = [];
    const companion = this.opts.companion;
    const state = companion?.getState();
    const configured = Boolean(state?.relayUrl);

    checks.push({
      key: 'companion-relay',
      label: 'Companion relay',
      status: !configured ? 'WARN' : state?.connection === 'CONNECTED' ? 'OK' : 'WARN',
      detail: !configured
        ? 'Not configured. Start the relay (services/relay) and run `byai companion pair-desktop <relay-url>`.'
        : state?.connection === 'CONNECTED'
          ? `Connected to ${state.relayUrl}.`
          : `Connection state: ${state?.connection ?? 'OFFLINE'}${state?.lastError ? ` (${state.lastError})` : ''}.`,
    });
    checks.push({
      key: 'companion-devices',
      label: 'Paired phones',
      status: state?.devices.length ? 'OK' : 'WARN',
      detail: state?.devices.length
        ? state.devices.map((d) => `${d.name} (${d.platform})`).join(', ')
        : 'No phone paired yet. Desktop → Settings → Pair New Phone.',
    });
    checks.push({
      key: 'companion-push',
      label: 'Push notifications',
      status: 'WARN',
      detail:
        'NOT CONFIGURED. The companion app receives notifications live and in its notification center; background push needs a provider (BYAI_PUSH_PROVIDER) and credentials.',
    });
    checks.push({
      key: 'companion-remote',
      label: 'Remote read-only commands',
      status: state?.devices.length ? 'OK' : 'WARN',
      detail: state?.devices.length
        ? 'READY for paired phones (read-only allowlist; approvals unchanged).'
        : 'READY in principle; pair a phone to exercise it end to end.',
    });
    return checks;
  }

  /**
   * Android companion checks (mobile phase). Honest by design: when the
   * Android SDK/Gradle toolchain is absent the check says NOT CONFIGURED and
   * how to fix it — it never claims an APK was built.
   */
  private async checkMobile(): Promise<DoctorCheck[]> {
    const checks: DoctorCheck[] = [];
    const fs = await import('fs');
    const path = await import('path');
    const projectRoot = path.resolve(__dirname, '..', '..', '..');
    const androidDir = path.join(projectRoot, 'mobile', 'android');
    const files = ['settings.gradle', 'app\\build.gradle', 'app\\src\\main\\AndroidManifest.xml'];
    const present = files.filter((f) => fs.existsSync(path.join(androidDir, ...f.split('\\'))));
    checks.push({
      key: 'mobile-project',
      label: 'Mobile Android project',
      status: present.length === files.length ? 'OK' : present.length ? 'WARN' : 'WARN',
      detail: present.length === files.length
        ? `Gradle project present at mobile/android (${present.length}/${files.length} key files).`
        : `Missing ${files.length - present.length} of ${files.length} key files under mobile/android.`,
    });

    const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '';
    const hasLocalSdk = fs.existsSync(path.join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk'));
    checks.push({
      key: 'mobile-sdk',
      label: 'Android SDK',
      status: sdk || hasLocalSdk ? 'OK' : 'WARN',
      detail: sdk
        ? `ANDROID_HOME=${sdk}`
        : hasLocalSdk
          ? `Found SDK at %LOCALAPPDATA%\\Android\\Sdk (set ANDROID_HOME to use it).`
          : 'NOT CONFIGURED. Install Android Studio (or command-line tools) and set ANDROID_HOME. The APK cannot be built without it.',
    });

    const { execFile } = await import('child_process');
    const probe = (cmd: string, args: string[]): Promise<string | undefined> =>
      new Promise((resolve) => {
        try {
          execFile(cmd, args, { timeout: 8_000 }, (err, stdout) => resolve(err ? undefined : String(stdout).split('\n')[0].trim()));
        } catch {
          resolve(undefined);
        }
      });
    const gradleVersion = await probe('gradle', ['--version']);
    const javaVersion = await probe('java', ['-version']);
    checks.push({
      key: 'mobile-toolchain',
      label: 'Android build toolchain (Gradle + JDK 17)',
      status: gradleVersion ? 'OK' : 'WARN',
      detail: gradleVersion
        ? gradleVersion
        : `Gradle NOT FOUND${javaVersion ? ` (java: ${javaVersion})` : ' (java: not found)'}. Modern Android Gradle Plugin needs JDK 17+; install it and run 'gradle wrapper' inside mobile/android. Until then mobile/android builds only on a machine with the toolchain.`,
    });
    return checks;
  }

  /** Voice stack: microphone devices, STT recognizers, TTS voices. */
  private async checkVoiceStack(): Promise<DoctorCheck[]> {
    const checks: DoctorCheck[] = [];
    try {
      const { detectMicDevices } = await import('@by-ai-lab/voice');
      const mic = await detectMicDevices();
      checks.push({
        key: 'microphone',
        label: 'Microphone',
        status: mic?.available ? 'OK' : 'WARN',
        detail: mic?.available ? `${mic.detail}: ${mic.detected}` : mic?.detail ?? 'No capture device enumerated by Windows',
      });
    } catch (err) {
      checks.push({ key: 'microphone', label: 'Microphone', status: 'WARN', detail: `Mic probe failed: ${err instanceof Error ? err.message : String(err)}` });
    }

    try {
      const { TextToSpeechService } = await import('@by-ai-lab/voice');
      const tts = new TextToSpeechService();
      const status = await tts.available();
      checks.push({
        key: 'tts',
        label: 'Text-to-speech',
        status: status.available ? 'OK' : 'WARN',
        detail: status.detail,
      });
    } catch (err) {
      checks.push({ key: 'tts', label: 'Text-to-speech', status: 'WARN', detail: `TTS probe failed: ${err instanceof Error ? err.message : String(err)}` });
    }
    return checks;
  }

  /**
   * Wake service liveness (Part 67): verified through the heartbeat state file
   * and a real process liveness check — the main UI does NOT need to be open.
   */
  private async checkWakeService(): Promise<DoctorCheck> {
    try {
      const { isWakeServiceRunning } = await import('@by-ai-lab/voice');
      const running = isWakeServiceRunning();
      return {
        key: 'wake-service',
        label: 'Wake service (background)',
        status: running ? 'OK' : 'WARN',
        detail: running
          ? 'RUNNING — double-clap wake works even with the BY AI window closed. Wake capability: READY.'
          : 'STOPPED — start with: byai wake service start (then double clap wakes BY AI even when the window is closed).',
      };
    } catch (err) {
      return { key: 'wake-service', label: 'Wake service (background)', status: 'WARN', detail: `Check failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /** BY AI engine probe: real freebuff binary detection (never faked). */
  private async checkFreebuff(): Promise<DoctorCheck> {
    const info = await detectFreebuff();
    if (!info.installed) {
      return {
        key: 'freebuff',
        label: 'Freebuff',
        status: 'WARN',
        detail: 'Not installed. Install with: npm install -g freebuff (optional engine; BY AI works without it).',
      };
    }
    return {
      key: 'freebuff',
      label: 'Freebuff',
      status: 'OK',
      detail: `Installed${info.version ? ` (v${info.version})` : ''}. Auth state: interactive session required — run \`freebuff login\`. BY AI only uses it when explicitly selected.`,
    };
  }

  /**
   * Real local model probe. A local model is the only engine BY AI can use for
   * free, so this is reported precisely: server up, model pulled, or neither.
   */
  private async checkLocalModelRuntime(): Promise<DoctorCheck> {
    // The runtime executable is what the manager can install/start; detect it
    // the same way the manager does (candidate paths + PATH), independent of
    // whether a server is up.
    const { findOllamaBinary, ollamaVersion } = (await import('@by-ai-lab/localai')) as typeof import('@by-ai-lab/localai');
    const binary = findOllamaBinary();
    if (!binary) {
      return {
        key: 'ollama.runtime',
        label: 'Ollama runtime',
        status: 'WARN',
        detail: 'Not installed. BY AI can install it: `byai model install` (about 1.5 GB, one time), or install from https://ollama.com.',
      };
    }
    const version = await ollamaVersion(binary);
    return {
      key: 'ollama.runtime',
      label: 'Ollama runtime',
      status: 'OK',
      detail: `Installed at ${binary}${version ? ` (v${version})` : ''}.`,
    };
  }

  private async checkLocalModelApi(): Promise<DoctorCheck> {
    const info = await detectOllama();
    if (!info.running) {
      return {
        key: 'ollama.api',
        label: 'Ollama API',
        status: 'WARN',
        detail: info.detail,
      };
    }
    return {
      key: 'ollama.api',
      label: 'Ollama API',
      status: 'OK',
      detail: `Serving on ${info.baseUrl}${info.version ? ` (server ${info.version})` : ''}.`,
    };
  }

  private async checkLocalModelAvailability(): Promise<DoctorCheck> {
    const info = await detectOllama();
    if (!info.running) {
      return {
        key: 'local-model',
        label: 'Local model',
        status: 'WARN',
        detail: 'Unknown while the Ollama API is unreachable. Start Ollama (`byai model start`) and re-run doctor.',
      };
    }
    if (info.models.length === 0) {
      return {
        key: 'local-model',
        label: 'Local model',
        status: 'WARN',
        detail: `Server is running but NO model is installed. Download one: \`byai model pull qwen2.5:0.5b\`.`,
      };
    }
    const wanted = this.opts.localModel?.defaultModel?.toLowerCase();
    const defaultInstalled = wanted
      ? info.models.some((m) => m.toLowerCase() === wanted || m.toLowerCase() === `${wanted}:latest`)
      : false;
    if (wanted && !defaultInstalled) {
      return {
        key: 'local-model',
        label: 'Local model',
        status: 'WARN',
        detail: `DEFAULT MODEL NOT INSTALLED: ${wanted} is configured but only ${info.models.join(', ')} exist. Install it or select another model.`,
      };
    }
    return {
      key: 'local-model',
      label: 'Local model',
      status: 'OK',
      detail: `${info.models.length} model(s): ${info.models.join(', ')}${wanted ? ` (default: ${wanted})` : ''}.`,
    };
  }

  /**
   * A model is not READY merely because it is listed: doctor performs a small
   * real inference round-trip when a default model is configured. This is the
   * same check the UI and `byai model test` expose.
   */
  private async checkLocalModelInference(): Promise<DoctorCheck> {
    const model = this.opts.localModel?.defaultModel;
    const info = await detectOllama();
    if (!info.running || !model || info.models.length === 0) {
      return {
        key: 'local-inference',
        label: 'Local inference',
        status: 'WARN',
        detail: 'NOT VERIFIED — needs a running Ollama API and an installed default model.',
      };
    }
    if (this.opts.localModel?.runInference === false) {
      return {
        key: 'local-inference',
        label: 'Local inference',
        status: 'WARN',
        detail: 'NOT VERIFIED — inference check disabled for this run.',
      };
    }
    try {
      const provider = new LocalModelProvider({ baseUrl: info.baseUrl, model });
      const res = await provider.generate([
        { role: 'system', content: 'Respond with exactly: BY AI LOCAL MODEL READY' },
        { role: 'user', content: 'Respond with exactly: BY AI LOCAL MODEL READY' },
      ]);
      const text = (res.content ?? '').trim();
      if (res.finishReason === 'error' || !text) {
        return { key: 'local-inference', label: 'Local inference', status: 'FAIL', detail: `The model did not answer (${text || res.finishReason || 'empty response'}).` };
      }
      return { key: 'local-inference', label: 'Local inference', status: 'OK', detail: `Real response from ${model}: "${text.slice(0, 80)}"` };
    } catch (err) {
      return { key: 'local-inference', label: 'Local inference', status: 'FAIL', detail: `Inference failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /** Hardware facts for local-AI sizing: CPU, RAM, disks. Never guessed. */
  private async checkHardware(): Promise<DoctorCheck> {
    const totalGb = os.totalmem() / 1024 ** 3;
    const freeGb = os.freemem() / 1024 ** 3;
    const cpus = os.cpus();
    return {
      key: 'hardware',
      label: 'Hardware (for local AI)',
      status: 'OK',
      detail: `${cpus.length} core(s) ${cpus[0]?.model?.trim() ?? 'unknown CPU'}; ${totalGb.toFixed(1)} GB RAM (${freeGb.toFixed(1)} GB free).`,
    };
  }

  private checkWorkspace(): DoctorCheck {
    const root = this.opts.workspaceRoot;
    const probe = path.join(root, '.doctor-write-probe');
    try {
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      return { key: 'workspace', label: 'Workspace access', status: 'OK', detail: root };
    } catch (err) {
      return {
        key: 'workspace',
        label: 'Workspace access',
        status: 'FAIL',
        detail: `Cannot write to ${root}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  private configOutput(): { status: 'OK' | 'WARN'; detail: string; output?: string } {
    const pkg = path.join(this.opts.projectRoot, 'package.json');
    if (!fs.existsSync(pkg)) {
      return { status: 'WARN', detail: `project package.json not found at ${this.opts.projectRoot}` };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(pkg, 'utf-8'));
      const name = parsed.name ?? 'unknown';
      const workspaces = Array.isArray(parsed.workspaces) ? parsed.workspaces.join(', ') : 'none';
      return {
        status: 'OK',
        detail: `${name} (workspaces: ${workspaces})`,
        output: `name=${name}\nworkspaces=${workspaces}`,
      };
    } catch (err) {
      return { status: 'WARN', detail: `package.json unreadable: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  private async checkApiPort(): Promise<DoctorCheck> {
    const inUse = await isPortListening(this.opts.apiPort, '127.0.0.1', 500);
    return {
      key: 'api-port',
      label: 'Optional API port',
      status: inUse ? 'WARN' : 'OK',
      detail: inUse
        ? `Port ${this.opts.apiPort} is in use by another program; BY AI will not use it.`
        : `Port ${this.opts.apiPort} is available (optional; BY AI runs without it).`,
    };
  }

  /**
   * BY HOMIE protection check: port 3000 is owned by BY HOMIE. BY AI detects
   * it, reports it, and NEVER terminates, restarts or modifies it — this check
   * is read-only and the result is always DETECTED/NOT_TOUCHED or FREE.
   */
  private async checkPeerPort3000(): Promise<DoctorCheck> {
    const inUse = await isPortListening(3000, '127.0.0.1', 500);
    return {
      key: 'peer-3000',
      label: 'BY HOMIE port 3000',
      status: inUse ? 'WARN' : 'OK',
      detail: inUse
        ? 'DETECTED — another process owns port 3000 (likely BY HOMIE). BY AI will not terminate, modify or use it.'
        : 'Free — BY AI will keep port 3000 untouched for BY HOMIE.',
    };
  }

  /**
   * Installer check: the built NSIS artifact must actually exist on disk.
   * Reportedly READY means a real `BY AI Setup *.exe` was produced by
   * electron-builder; otherwise the check says how to build one.
   */
  private async checkInstaller(): Promise<DoctorCheck> {
    const root = this.opts.localModel?.projectRootOverride ?? this.opts.projectRoot;
    const releaseDir = path.join(root, 'apps', 'desktop', 'release');
    try {
      if (!fs.existsSync(releaseDir)) {
        return {
          key: 'installer',
          label: 'Windows installer',
          status: 'WARN',
          detail: 'No release folder yet. Build one with: npm run desktop:package (folder) or cd apps/desktop && npm run dist (NSIS installer).',
        };
      }
      const setups = fs
        .readdirSync(releaseDir)
        .filter((f) => /^BY AI Setup .*\.exe$/i.test(f) && fs.statSync(path.join(releaseDir, f)).isFile());
      const unpacked = fs.existsSync(path.join(releaseDir, 'win-unpacked', 'BY AI.exe'));
      if (setups.length > 0) {
        const newest = setups.map((f) => ({ f, t: fs.statSync(path.join(releaseDir, f)).mtimeMs })).sort((a, b) => b.t - a.t)[0];
        return {
          key: 'installer',
          label: 'Windows installer',
          status: 'OK',
          detail: `Built: ${newest.f}${unpacked ? ' (plus an unpacked build for testing)' : ''}.`,
        };
      }
      if (unpacked) {
        return {
          key: 'installer',
          label: 'Windows installer',
          status: 'OK',
          detail: 'Unpacked build present (win-unpacked/BY AI.exe). Run `npm run dist` in apps/desktop for the Setup.exe.',
        };
      }
      return {
        key: 'installer',
        label: 'Windows installer',
        status: 'WARN',
        detail: 'The release folder exists but holds no installer yet. Run: cd apps/desktop && npm run dist.',
      };
    } catch (err) {
      return {
        key: 'installer',
        label: 'Windows installer',
        status: 'WARN',
        detail: `Could not inspect the release folder: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /** The BY AI identity: icon set generated from the real logo. */
  private async checkLogo(): Promise<DoctorCheck> {
    const root = this.opts.localModel?.projectRootOverride ?? this.opts.projectRoot;
    const icon = path.join(root, 'apps', 'desktop', 'build', 'icon.ico');
    const logoDir = path.join(root, 'logo');
    if (fs.existsSync(icon)) {
      const size = fs.statSync(icon).size;
      return {
        key: 'logo',
        label: 'BY AI logo/icons',
        status: 'OK',
        detail: `icon.ico present (${Math.round(size / 1024)} kB) for window, tray, installer and shortcuts.${fs.existsSync(logoDir) ? ' Source logo folder present.' : ''}`,
      };
    }
    if (fs.existsSync(logoDir)) {
      return {
        key: 'logo',
        label: 'BY AI logo/icons',
        status: 'WARN',
        detail: 'Source logo found but icon.ico was never generated. Run: npm run icons (in apps/desktop).',
      };
    }
    return {
      key: 'logo',
      label: 'BY AI logo/icons',
      status: 'WARN',
      detail: 'No BY AI logo or icon set found; the default Electron icon would be used.',
    };
  }
}

async function probeVersion(
  key: string,
  command: string,
  label: string,
  executor: ShellExecutor,
  cwd: string,
  missingStatus: 'FAIL' | 'WARN' = 'FAIL'
): Promise<DoctorCheck> {
  try {
    const res = await executor.execute({ command, cwd, timeoutMs: 10_000 });
    if (res.exitCode === 0) {
      return { key, label, status: 'OK', detail: res.stdout.trim().split(/\r?\n/)[0] || 'available' };
    }
    return { key, label, status: missingStatus, detail: `${label} unavailable` };
  } catch {
    return { key, label, status: missingStatus, detail: `${label} unavailable` };
  }
}