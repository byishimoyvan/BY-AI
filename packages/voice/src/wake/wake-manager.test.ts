import { describe, it, expect } from 'vitest';
import { WakeManager, WAKE_MODES } from './wake-manager';
import { LocalWakeWordProvider, PlatformWakeWordProvider } from './wake-word';
import { AudioPermissionManager } from './audio-permission-manager';

describe('WakeManager', () => {
  it('defaults to OFF with the mic off and no listening', () => {
    const w = new WakeManager();
    const s = w.status();
    expect(s.mode).toBe('OFF');
    expect(s.enabled).toBe(false);
    expect(s.mic).toBe('MIC_OFF');
    expect(s.detectionActive).toBe(false);
  });

  it('exposes exactly the four supported wake modes', () => {
    expect(WAKE_MODES).toEqual(['OFF', 'CLAP_WAKE', 'WAKE_WORD', 'CLAP_AND_WAKE_WORD']);
  });

  it('rejects an unknown wake mode', () => {
    expect(() => new WakeManager({ initialMode: 'ALWAYS' as never })).toThrow();
  });

  it('never listens before an explicit mic grant', () => {
    const w = new WakeManager({ initialMode: 'CLAP_WAKE' });
    expect(w.status().detectionActive).toBe(false);
    expect(w.getMicState()).toBe('MIC_OFF');
  });

  it('enters WAKE_DETECTION_ACTIVE only after a grant', () => {
    const w = new WakeManager({ initialMode: 'CLAP_WAKE' });
    w.grantMic(true);
    expect(w.getMicState()).toBe('WAKE_DETECTION_ACTIVE');
    expect(w.status().detectionActive).toBe(true);
  });

  it('revoking the grant stops listening and returns to MIC_OFF', () => {
    const w = new WakeManager({ initialMode: 'CLAP_AND_WAKE_WORD' });
    w.grantMic(true);
    w.grantMic(false);
    expect(w.getMicState()).toBe('MIC_OFF');
    expect(w.status().detectionActive).toBe(false);
  });

  it('goes back to MIC_ACTIVE when the mode is switched back to OFF', () => {
    const w = new WakeManager({ initialMode: 'WAKE_WORD' });
    w.grantMic(true);
    w.setMode('OFF');
    expect(w.getMicState()).toBe('MIC_ACTIVE');
    expect(w.status().detectionActive).toBe(false);
  });

  it('ignores wake frames and wake words while OFF or ungranted', () => {
    const w = new WakeManager({ initialMode: 'CLAP_WAKE' });
    const loud = new Int16Array(160);
    loud.fill(9000);
    w.feedClapFrame(loud);
    w.onWakeWordMatch();
    expect(w.lastWake()).toBe(0);
  });

  it('records a real wake after a granted double-clap and wake word', () => {
    const w = new WakeManager({ initialMode: 'CLAP_AND_WAKE_WORD' });
    w.grantMic(true);
    w.feedClapFrame(new Int16Array(160).fill(9000));
    w.onWakeWordMatch();
    expect(w.lastWake()).toBeGreaterThan(0);
  });

  it('always reports that no raw samples are retained', () => {
    const w = new WakeManager({ initialMode: 'CLAP_WAKE' });
    w.grantMic(true);
    expect(w.status().privacy.listensRetainedSamples).toBe(false);
  });
});

describe('wake word matching', () => {
  it('matches only a real transcript containing the wake word', () => {
    const p = new LocalWakeWordProvider('hey by');
    expect(p.match('hey by create a project').matched).toBe(true);
    expect(p.match('what time is it').matched).toBe(false);
    expect(p.match('...').matched).toBe(false);
  });

  it('cannot wake when no wake word is configured', () => {
    const p = new LocalWakeWordProvider('');
    expect(p.match('anything at all').matched).toBe(false);
  });

  it('platform provider honestly reports unavailable instead of faking a wake', () => {
    const p = new PlatformWakeWordProvider();
    expect(p.available).toBe(false);
    expect(p.match().matched).toBe(false);
  });
});

describe('AudioPermissionManager', () => {
  it('starts with the mic off, no uploads and no stored audio', () => {
    const a = new AudioPermissionManager();
    const s = a.snapshot();
    expect(s.state).toBe('MIC_OFF');
    expect(s.uploads).toEqual([]);
    expect(s.rawAudioStored).toBe(false);
  });

  it('shows WAKE_DETECTION_ACTIVE only when granted and in a wake mode', () => {
    const a = new AudioPermissionManager();
    a.grant(true);
    expect(a.micState()).toBe('MIC_ACTIVE');
    a.setWakeMode('CLAP_WAKE');
    expect(a.micState()).toBe('WAKE_DETECTION_ACTIVE');
    a.grant(false);
    expect(a.micState()).toBe('MIC_OFF');
  });
});
