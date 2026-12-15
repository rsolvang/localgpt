import { requestDeadline, withRequestDeadline } from './networkWork';
import { keepWorkRunning, withBackgroundWork } from './chatBackground';
import { type AudioPlayer, createAudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import * as Speech from 'expo-speech';
import { create } from 'zustand';

import { setAudioMode } from './audioMode';
import { trimUrl } from './llm';
import { splitSentences } from './sentences';
import { toSpeakable } from './speechText';
import { authFetch } from './auth';

export type TtsEngine = 'device' | 'kokoro';
export interface TtsCfg {
  engine: TtsEngine;
  baseUrl: string;
  voice: string;
  speed: number;
}
export type TtsState = 'idle' | 'loading' | 'playing';

let clipN = 0;
async function fetchClip(text: string, cfg: TtsCfg, signal: AbortSignal): Promise<string> {
  const deadline = requestDeadline(30000, signal);
  try {
    const r = await authFetch(`${trimUrl(cfg.baseUrl)}/v1/audio/speech`, {
      method: 'POST',
      signal: deadline.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'kokoro', input: text, voice: cfg.voice, speed: cfg.speed, response_format: 'mp3', stream: false }),
    });
    if (!r.ok) throw new Error(`Speech failed (HTTP ${r.status})`);
    const bytes = new Uint8Array(await r.arrayBuffer());
    const f = new File(Paths.cache, `tts-${Date.now()}-${clipN++}.mp3`);
    f.create({ overwrite: true });
    f.write(bytes);
    return f.uri;
  } finally { deadline.dispose(); }
}

const safeDelete = (uri: string) => {
  try {
    new File(uri).delete();
  } catch {}
};

/**
 * Ordered sentence-by-sentence speech: clips are synthesized one ahead of playback so audio starts
 * after the first sentence and gaps between sentences stay short.
 */
export class TtsQueue {
  private pending: string[] = [];
  private clips: Promise<string>[] = [];
  private player: AudioPlayer | null = null;
  private uri: string | null = null;
  private playing = false;
  private finished = false;
  private stopped = false;
  private drained = false;
  private controller = new AbortController();
  private releaseWork?: () => void;

  onState: (s: TtsState) => void = () => {};
  onLevel?: (v: number) => void;
  onDrained?: () => void;
  onError?: (e: Error) => void;

  constructor(private cfg: () => TtsCfg) {}

  private prefetch() {
    if (this.cfg().engine === 'device') return;
    // keep at most 2 clips (current + next) in flight
    while (this.clips.length < 2 && this.pending.length) {
      const p = fetchClip(this.pending.shift()!, this.cfg(), this.controller.signal);
      p.catch(() => {}); // surfaced when awaited
      this.clips.push(p);
    }
  }

  enqueue(sentence: string) {
    const t = sentence.trim();
    if (!t || this.stopped) return;
    this.releaseWork ??= keepWorkRunning('Reading aloud', 'playback');
    this.pending.push(t);
    this.prefetch();
    if (!this.playing) this.next();
  }

  /** No more sentences will be added; fires onDrained once everything has played. */
  finish() {
    this.finished = true;
    if (!this.playing && !this.clips.length && !this.pending.length) this.drain();
  }

  private drain() {
    if (this.drained || this.stopped) return;
    this.drained = true;
    this.releaseWork?.();
    this.releaseWork = undefined;
    this.releasePlayer(); // Call mode drops a drained queue without stop(), so free the last clip here
    this.onState('idle');
    this.onDrained?.();
  }

  /** On-device engine: the OS speaks each sentence directly (no clip, no level metering). */
  private speakDevice() {
    const text = this.pending.shift();
    if (!text) {
      this.playing = false;
      if (this.finished) this.drain();
      else this.onState('loading');
      return;
    }
    this.playing = true;
    this.onState('playing');
    const done = () => {
      if (!this.stopped) this.next();
    };
    Speech.speak(text, {
      rate: this.cfg().speed,
      onDone: done,
      onError: (e) => {
        if (this.stopped) return;
        this.onError?.(e);
        done();
      },
    });
  }

  private async next() {
    if (this.stopped) return;
    if (this.cfg().engine === 'device') return this.speakDevice();
    this.prefetch();
    const clip = this.clips.shift();
    if (!clip) {
      this.playing = false;
      if (this.finished) this.drain();
      else this.onState('loading');
      return;
    }
    this.playing = true;
    if (!this.player) this.onState('loading');
    let uri: string;
    try {
      uri = await clip;
    } catch (e: any) {
      if (this.stopped) return;
      this.onError?.(e);
      this.next();
      return;
    }
    if (this.stopped) return safeDelete(uri);
    this.prefetch();
    this.releasePlayer();
    let p: AudioPlayer;
    try {
      p = this.player = createAudioPlayer({ uri });
      p.setActiveForLockScreen(true, { title: 'Read aloud', artist: 'localGPT' });
    } catch (e) {
      safeDelete(uri);
      this.releasePlayer();
      this.onError?.(e as Error);
      this.next();
      return;
    }
    if (this.onLevel && p.isAudioSamplingSupported) {
      p.setAudioSamplingEnabled(true);
      p.addListener('audioSampleUpdate', (s) => {
        const f = s.channels[0]?.frames ?? [];
        let sum = 0;
        for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
        this.onLevel?.(Math.min(1, Math.sqrt(sum / Math.max(1, f.length)) * 4));
      });
    }
    this.uri = uri;
    p.addListener('playbackStatusUpdate', (s) => {
      if (this.player !== p) return;
      // native reports load/decode failures as `error` (not in the AudioStatus type) and never finishes;
      // skip the clip instead of stalling the queue forever
      const err = (s as { error?: string | null }).error;
      if (!s.didJustFinish && !err) return;
      if (err) this.onError?.(new Error(err));
      this.onLevel?.(0);
      this.next();
    });
    this.onState('playing');
    try { p.play(); } catch (e) {
      this.releasePlayer();
      this.onError?.(e as Error);
      this.next();
    }
  }

  /**
   * `remove()` only drops expo-audio's registry entry; `release()` frees the native player (and its
   * sampling tap / Android Visualizer). Without it every sentence leaked a native player until GC, and
   * long conversations exhausted audio resources until the app was restarted.
   */
  private releasePlayer() {
    const p = this.player;
    this.player = null;
    if (p) {
      try {
        p.setActiveForLockScreen(false);
        p.pause();
        p.remove();
        p.release();
      } catch {}
    }
    if (this.uri) safeDelete(this.uri);
    this.uri = null;
  }

  stop() {
    this.stopped = true;
    this.controller.abort();
    this.releaseWork?.();
    this.releaseWork = undefined;
    Speech.stop();
    this.pending = [];
    this.clips.forEach((c) => c.then(safeDelete, () => {}));
    this.clips = [];
    this.releasePlayer();
    this.playing = false;
    this.onLevel?.(0);
    this.onState('idle');
  }
}

/** Global read-aloud state: only one message speaks at a time. */
export const useTts = create<{ playingKey: string | null; state: TtsState }>(() => ({ playingKey: null, state: 'idle' }));

let current: TtsQueue | null = null;

export function stopSpeaking() {
  current?.stop();
  current = null;
  useTts.setState({ playingKey: null, state: 'idle' });
}

export function speakText(text: string, key: string, cfg: () => TtsCfg, onError?: (e: Error) => void) {
  stopSpeaking();
  setAudioMode({ allowsRecording: false, interruptionMode: 'duckOthers' });
  const q = (current = new TtsQueue(cfg));
  useTts.setState({ playingKey: key, state: 'loading' });
  q.onState = (s) => current === q && s !== 'idle' && useTts.setState({ state: s });
  q.onDrained = () => current === q && stopSpeaking();
  q.onError = (e) => {
    if (current !== q) return;
    stopSpeaking();
    onError?.(e);
  };
  splitSentences(toSpeakable(text)).forEach((s) => q.enqueue(s));
  q.finish();
}

export async function listVoices(baseUrl: string): Promise<string[]> {
  return withBackgroundWork('Loading voices', () => withRequestDeadline(15000, undefined, async (signal) => {
    const r = await authFetch(`${trimUrl(baseUrl)}/v1/audio/voices`, { signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return ((await r.json()).voices ?? []) as string[];
  }));
}
