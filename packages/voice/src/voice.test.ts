import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DEFAULT_VOICE_SETTINGS } from './types';
import { VoiceConfig } from './config';
import { MicrophonePermissionService } from './mic/microphone-permission-service';
import { VoiceInputService } from './mic/voice-input-service';
import { VoiceCommandService } from './command/voice-command-service';
import { EnergyVad, summarizeActivity } from './dsp/vad';
import { buildSpeakCommand, buildListVoicesCommand, buildProbeCommand } from './tts/text-to-speech-service';

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byai-voice-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('voice privacy defaults', () => {
  it('is entirely off with no uploads and no stored raw audio', () => {
    expect(DEFAULT_VOICE_SETTINGS.enabled).toBe(false);
    expect(DEFAULT_VOICE_SETTINGS.micState).toBe('MIC_OFF');
    expect(DEFAULT_VOICE_SETTINGS.wakeMode).toBe('OFF');
    expect(DEFAULT_VOICE_SETTINGS.tts.enabled).toBe(false);
    expect(DEFAULT_VOICE_SETTINGS.privacy.uploads).toEqual([]);
    expect(DEFAULT_VOICE_SETTINGS.privacy.storeRawAudio).toBe(false);
  });

  it('persists settings and falls back to defaults for a missing file', () => {
    const c = new VoiceConfig(dir);
    expect(c.load()).toEqual(DEFAULT_VOICE_SETTINGS);
    c.update((s) => {
      s.wakeMode = 'CLAP_WAKE';
      s.tts.enabled = true;
    });
    expect(new VoiceConfig(dir).load().wakeMode).toBe('CLAP_WAKE');
  });

  it('falls back to defaults when the settings file is corrupt', () => {
    fs.writeFileSync(path.join(dir, 'voice.json'), '{ not json', 'utf-8');
    expect(new VoiceConfig(dir).load()).toEqual(DEFAULT_VOICE_SETTINGS);
  });

  it('keeps the mic denied until an explicit grant', () => {
    const m = new MicrophonePermissionService();
    expect(m.getGranted()).toBe(false);
    expect(m.canListen()).toBe(false);
    expect(m.getState()).toBe('MIC_OFF');
  });

  it('notifies listeners when the mic state changes', () => {
    const m = new MicrophonePermissionService();
    const seen: string[] = [];
    m.onChange((s) => seen.push(s));
    m.setGranted(true);
    m.setState('MIC_ACTIVE');
    m.setGranted(false);
    expect(seen).toEqual(['MIC_ACTIVE', 'MIC_ACTIVE', 'MIC_OFF']);
  });

  it('reports WAKE_DETECTION_ACTIVE for a granted mic in a wake mode', () => {
    const m = new MicrophonePermissionService();
    m.setWakeListening(true);
    m.setGranted(true);
    expect(m.getState()).toBe('WAKE_DETECTION_ACTIVE');
    m.setWakeListening(false);
    expect(m.getState()).toBe('MIC_ACTIVE');
    m.setGranted(false);
    expect(m.getState()).toBe('MIC_OFF');
  });

  it('voice off resets the stored settings to off and MIC_OFF', async () => {
    const c = new VoiceConfig(dir);
    const svc = new VoiceInputService(c, new MicrophonePermissionService());
    c.update((s) => {
      s.enabled = true;
      s.micState = 'MIC_ACTIVE';
    });
    await svc.off();
    expect(c.load().enabled).toBe(false);
    expect(c.load().micState).toBe('MIC_OFF');
  });
});

describe('voice commands', () => {
  const vcs = new VoiceCommandService();

  it('maps a project request to a project.create action', () => {
    const c = vcs.classify('create a project called demo');
    expect(c.intent).toBe('create_project');
    expect(c.actions[0]).toEqual({ type: 'project.create', payload: { name: 'demo' } });
  });

  it('maps approvals and rejections to explicit actions only', () => {
    expect(vcs.classify('yes').actions[0].type).toBe('approval.approve');
    expect(vcs.classify('no').actions[0].type).toBe('approval.reject');
  });

  it('returns an unknown intent with no guessed actions', () => {
    const c = vcs.classify('what is the weather in Paris');
    expect(c.intent).toBe('unknown');
    expect(c.actions).toEqual([]);
  });
});

describe('energy VAD', () => {
  it('detects loud frames as speech and silence as not speech', () => {
    const vad = new EnergyVad(16000);
    expect(vad.isSpeech(new Array(512).fill(0.5))).toBe(true);
    expect(vad.isSpeech(new Array(512).fill(0))).toBe(false);
  });

  it('splits int16 PCM into normalized frames', () => {
    const data = new Int16Array(1024);
    data.fill(16384);
    const frames = EnergyVad.toFrames(data, 512);
    expect(frames).toHaveLength(2);
    expect(frames[0][0]).toBeCloseTo(0.5, 5);
  });

  it('summarizes frame activity levels', () => {
    expect(summarizeActivity([]).level).toBe('silent');
    expect(summarizeActivity([0.5, 0.4, 0.001]).level).toBe('active');
    expect(summarizeActivity([0.5, 0.001, 0.001, 0.001]).level).toBe('quiet');
  });
});

describe('TTS command building (no speech during tests)', () => {
  it('quotes the spoken text for PowerShell', () => {
    const cmd = buildSpeakCommand('hello there');
    expect(cmd).toContain('Add-Type -AssemblyName System.Speech');
    expect(cmd).toContain('.Speak(');
    expect(cmd).toContain('hello there');
  });

  it('escapes embedded single quotes so the command stays valid', () => {
    const q = String.fromCharCode(39);
    const text = 'it' + q + 's fine';
    const cmd = buildSpeakCommand(text);
    expect(cmd).toContain(q + text.split(q).join(q + q) + q);
  });

  it('clamps rate and volume into the real supported ranges', () => {
    expect(buildSpeakCommand('x', { rate: 99 })).toContain('$s.Rate = 10');
    expect(buildSpeakCommand('x', { rate: -99 })).toContain('$s.Rate = -10');
    expect(buildSpeakCommand('x', { volume: 500 })).toContain('$s.Volume = 100');
  });

  it('selects a requested voice', () => {
    expect(buildSpeakCommand('x', { voice: 'Microsoft David' })).toContain('SelectVoice(');
    expect(buildSpeakCommand('x', { voice: 'default' })).not.toContain('SelectVoice');
  });

  it('probes and lists voices through the real Windows API', () => {
    expect(buildProbeCommand()).toContain('GetInstalledVoices');
    expect(buildListVoicesCommand()).toContain('VoiceInfo.Name');
  });
});
