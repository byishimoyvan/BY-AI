import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { VoiceService } from './voice-service';
import { DEFAULT_VOICE_SETTINGS } from './types';

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byai-vs-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('VoiceService', () => {
  it('starts fully off and never listens by default', () => {
    const v = new VoiceService({ dir });
    expect(v.loadSettings()).toEqual(DEFAULT_VOICE_SETTINGS);
    expect(v.getMicState()).toBe('MIC_OFF');
    expect(v.wakeStatus().detectionActive).toBe(false);
  });

  it('setting a wake mode alone does not grant the microphone', () => {
    const v = new VoiceService({ dir });
    v.setWakeMode('CLAP_WAKE');
    expect(v.getMicState()).toBe('MIC_OFF');
    expect(v.wakeStatus().detectionActive).toBe(false);
  });

  it('rejects an unknown wake mode without changing state', () => {
    const v = new VoiceService({ dir });
    expect(() => v.setWakeMode('SHOUT' as never)).toThrow();
    expect(v.loadSettings().wakeMode).toBe('OFF');
  });

  it('a granted mic in a wake mode becomes WAKE_DETECTION_ACTIVE', () => {
    const v = new VoiceService({ dir });
    v.setWakeMode('WAKE_WORD');

    v.setMicGranted(true);
    expect(v.getMicState()).toBe('WAKE_DETECTION_ACTIVE');
  });

  it('switching the mode back to OFF returns an active mic to MIC_ACTIVE', () => {
    const v = new VoiceService({ dir });
    v.setWakeMode('CLAP_WAKE');
    v.setMicGranted(true);
    v.setWakeMode('OFF');
    expect(v.getMicState()).toBe('MIC_ACTIVE');
    expect(v.wakeStatus().detectionActive).toBe(false);
  });

  it('reopening the service restores the persisted wake mode and grant', () => {
    const first = new VoiceService({ dir });
    first.setWakeMode('WAKE_WORD');

    first.setMicGranted(true);
    first.setSpeaker(true);

    const second = new VoiceService({ dir });
    expect(second.loadSettings().wakeMode).toBe('WAKE_WORD');
    expect(second.getMicState()).toBe('WAKE_DETECTION_ACTIVE');
    expect(second.loadSettings().tts.enabled).toBe(true);
  });

  it('revoking resets the persisted grant back to off', async () => {
    const first = new VoiceService({ dir });
    first.setMicGranted(true);
    await first.off();

    const second = new VoiceService({ dir });
    expect(second.getMicState()).toBe('MIC_OFF');
    expect(second.loadSettings().enabled).toBe(false);
  });

  it('refuses to listen when the mic is not granted', async () => {
    const v = new VoiceService({ dir });
    const r = await v.listen(100);
    expect(r.transcript).toBe('');
    expect(r.detail).toContain('microphone is OFF');
  });

  it('fires a real wake only when a granted mic and a matching mode are both set', () => {
    const v = new VoiceService({ dir });
    const noGrant = v.checkWakeWord('hey by hello');
    expect(noGrant.matched).toBe(true);
    expect(noGrant.wakeFired).toBe(false);

    v.setWakeMode('WAKE_WORD');
    const stillNoGrant = v.checkWakeWord('hey by hello');
    expect(stillNoGrant.wakeFired).toBe(false);

    v.setMicGranted(true);
    const granted = v.checkWakeWord('hey by hello');
    expect(granted.matched).toBe(true);
    expect(granted.wakeFired).toBe(true);
    expect(v.wakeStatus().lastWakeMs).toBeGreaterThan(0);
  });

  it('does not wake on a transcript without the wake word', () => {
    const v = new VoiceService({ dir });
    v.setWakeMode('CLAP_AND_WAKE_WORD');
    v.setMicGranted(true);
    const r = v.checkWakeWord('play some music');
    expect(r.matched).toBe(false);
    expect(r.wakeFired).toBe(false);
    expect(v.wakeStatus().lastWakeMs).toBe(0);
  });

  it('interprets a transcript without executing anything', () => {
    const v = new VoiceService({ dir });
    const c = v.interpret('create a project called demo');
    expect(c.intent).toBe('create_project');
    expect(c.actions[0].type).toBe('project.create');
  });

  it('refuses to speak while the speaker is off', async () => {
    const v = new VoiceService({ dir });
    const r = await v.say('hello');
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('speaker is OFF');
  });
});
