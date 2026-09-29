import type { OrchestrationSettings } from './types';

/**
 * Default orchestration settings. The defaults enforce the phase's rules:
 * automatic selection on, local-only always, fallback + verification on for
 * difficult tasks, NO automatic model downloads, and a bounded deadline so the
 * user is never left staring at a hung model.
 */
export const DEFAULT_SETTINGS: OrchestrationSettings = {
  autoSelect: true,
  speedPreference: 'balanced',
  allowAutoInstall: false,
  allowFallback: true,
  allowVerification: true,
  keepPreferredWarm: true,
  useVision: true,
  useReasoning: true,
  localOnly: true,
  maxAttempts: 3,
  deadlineMs: 300_000,
};

export function mergeSettings(overrides?: Partial<OrchestrationSettings>): OrchestrationSettings {
  return { ...DEFAULT_SETTINGS, ...(overrides ?? {}) };
}