import { MicState, MicrophoneDeviceInfo } from '../types';
import { detectMicDevices } from './windows-audio';

/**
 * MicrophonePermissionService — the ONLY place that decides whether BY AI may
 * use the microphone. It is conservative by default and never assumes a device:
 * availability is probed for real, and activation requires an explicit grant
 * (via the Voice & Privacy settings / `byai voice on`).
 */
export class MicrophonePermissionService {
  private grant = false;
  private state: MicState = 'MIC_OFF';
  private listeners: ((s: MicState) => void)[] = [];

  /** Grants or revokes microphone access explicitly. Default: denied. */
  setGranted(granted: boolean): void {
    this.grant = granted;
    if (!granted) {
      this.setState('MIC_OFF');
      return;
    }
    this.setState(this.grantedWakeMode ? 'WAKE_DETECTION_ACTIVE' : 'MIC_ACTIVE');
  }

  /** When true, an active grant shows WAKE_DETECTION_ACTIVE instead of MIC_ACTIVE. */
  private grantedWakeMode = false;

  setWakeListening(wake: boolean): void {
    this.grantedWakeMode = wake;
    if (this.grant) {
      this.setState(wake ? 'WAKE_DETECTION_ACTIVE' : 'MIC_ACTIVE');
    }
  }

  getGranted(): boolean {
    return this.grant;
  }

  setState(state: MicState): void {
    this.state = state;
    for (const l of this.listeners) l(state);
  }

  getState(): MicState {
    return this.state;
  }

  /** Wake-listening is only permitted with an explicit grant too. */
  canListen(): boolean {
    return this.grant;
  }

  onChange(fn: (s: MicState) => void): void {
    this.listeners.push(fn);
  }

  /**
   * Real device probe: enumerates Windows audio capture endpoints. Never
   * fabricates a device — a missing device is reported as unavailable.
   */
  async detectDevice(): Promise<MicrophoneDeviceInfo | null> {
    try {
      return await detectMicDevices();
    } catch {
      return { available: false, detected: null, detail: 'Windows audio probe unavailable' };
    }
  }
}