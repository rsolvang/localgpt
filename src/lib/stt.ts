import { requestDeadline } from './networkWork';
import { keepWorkRunning, withBackgroundWork } from './chatBackground';
import { Asset } from 'expo-asset';
import { File, Paths } from 'expo-file-system';
import { type AudioRecorder, type RecordingOptions, AudioQuality, IOSOutputFormat, requestRecordingPermissionsAsync, requestNotificationPermissionsAsync } from 'expo-audio';
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';

import { setAudioMode } from './audioMode';
import { timeoutSignal, trimUrl } from './llm';
import { createVad, dbToLevel } from './vad';
import { authFetch } from './auth';

export type SttEngine = 'android' | 'whisper';
export interface WhisperCfg {
  whisperUrl: string;
  whisperModel: string;
}
export interface SttSession {
  /** Stops listening and resolves the final transcript ('' if nothing was said). */
  stop(): Promise<string>;
  cancel(): void;
}
export interface SttHandlers {
  onPartial?: (t: string) => void;
  onLevel: (v: number) => void;
  /** Fired once when the speaker stops talking (only when autoEnd). */
  onEndOfSpeech?: () => void;
  onError: (e: Error) => void;
  onSlowTranscribe?: () => void;
  autoEnd: boolean;
  /** Ordinary composer dictation; private sessions deliberately omit this. */
  background?: boolean;
  signal?: AbortSignal;
}

/** Small mono AAC: fast to upload, plenty for Whisper. Pass to useAudioRecorder. */
export const WHISPER_RECORDING: RecordingOptions = {
  extension: '.m4a',
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 48000,
  isMeteringEnabled: true,
  android: { outputFormat: 'mpeg4', audioEncoder: 'aac' },
  ios: { outputFormat: IOSOutputFormat.MPEG4AAC, audioQuality: AudioQuality.MEDIUM },
  web: { mimeType: 'audio/webm', bitsPerSecond: 48000 },
};

export async function startStt(engine: SttEngine, cfg: WhisperCfg, h: SttHandlers, recorder?: AudioRecorder): Promise<SttSession> {
  if (engine === 'android') return startAndroid(h);
  if (!recorder) throw new Error('Recorder not ready');
  return startWhisper(recorder, cfg, h);
}

async function startAndroid(h: SttHandlers, lang = 'en-US'): Promise<SttSession> {
  const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
  if (!perm.granted) throw new Error('Microphone permission denied');
  if (h.signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  const release = h.background ? keepWorkRunning('Recording dictation', 'microphone') : () => {};
  let final = '';
  let partial = '';
  let ended = false;
  let endedSpeech = false;
  let resolveStop: ((t: string) => void) | null = null;
  const text = () => `${final} ${partial}`.trim();
  const endOfSpeech = () => {
    if (h.autoEnd && !endedSpeech) {
      endedSpeech = true;
      h.onEndOfSpeech?.();
    }
  };
  const subs = [
    ExpoSpeechRecognitionModule.addListener('result', (e) => {
      const t = e.results[0]?.transcript ?? '';
      if (e.isFinal) {
        final = `${final} ${t}`.trim();
        partial = '';
      } else partial = t;
      h.onPartial?.(text());
    }),
    ExpoSpeechRecognitionModule.addListener('volumechange', (e) => h.onLevel(Math.max(0, Math.min(1, (e.value + 2) / 12)))),
    ExpoSpeechRecognitionModule.addListener('error', (e) => {
      if (e.error !== 'no-speech' && e.error !== 'aborted' && e.error !== 'speech-timeout') h.onError(new Error(e.message || e.error));
    }),
    ExpoSpeechRecognitionModule.addListener('end', () => {
      ended = true;
      release();
      h.onLevel(0);
      resolveStop?.(text());
      endOfSpeech();
    }),
  ];
  const cleanup = () => { release(); subs.forEach((s) => s.remove()); };
  try { ExpoSpeechRecognitionModule.start({
    lang,
    interimResults: true,
    continuous: !h.autoEnd,
    addsPunctuation: true,
    volumeChangeEventOptions: { enabled: true, intervalMillis: 80 },
  }); } catch (e) { cleanup(); throw e; }
  return {
    stop: () =>
      new Promise<string>((res) => {
        if (ended) {
          cleanup();
          return res(text());
        }
        // some recognizers never deliver 'end' (e.g. a dropped network session): don't hang the UI on it
        const timer = setTimeout(() => {
          ExpoSpeechRecognitionModule.abort();
          resolveStop?.(text());
        }, 2500);
        resolveStop = (t) => {
          clearTimeout(timer);
          resolveStop = null;
          cleanup();
          res(t);
        };
        ExpoSpeechRecognitionModule.stop();
      }),
    cancel: () => {
      cleanup();
      ExpoSpeechRecognitionModule.abort();
    },
  };
}

async function startWhisper(rec: AudioRecorder, cfg: WhisperCfg, h: SttHandlers): Promise<SttSession> {
  const perm = await requestRecordingPermissionsAsync();
  if (!perm.granted) throw new Error('Microphone permission denied');
  const bg = h.background ? !!(await requestNotificationPermissionsAsync().catch(() => null))?.granted : undefined;
  if (h.signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  const release = h.background ? keepWorkRunning('Recording dictation', 'microphone') : () => {};
  const controller = new AbortController();
  const abort = () => { controller.abort(); release(); };
  h.signal?.addEventListener('abort', abort, { once: true });
  const cleanup = () => { release(); h.signal?.removeEventListener('abort', abort); };
  try {
    await setAudioMode({ allowsRecording: true, ...(bg !== undefined ? { allowsBackgroundRecording: bg } : {}) });
    await rec.prepareToRecordAsync();
    if (h.signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    rec.record();
  } catch (e) { cleanup(); throw e; }
  const vad = createVad();
  let fired = false;
  const timer = setInterval(() => {
    let db: number;
    try {
      db = rec.getStatus().metering ?? -160;
    } catch {
      return clearInterval(timer); // recorder released (screen unmounted)
    }
    h.onLevel(dbToLevel(db));
    const s = vad.feed(db, Date.now());
    if ((s === 'end' || s === 'timeout') && h.autoEnd && !fired) {
      fired = true;
      h.onEndOfSpeech?.();
    }
  }, 80);
  const halt = async () => {
    clearInterval(timer);
    h.onLevel(0);
    await rec.stop();
  };
  return {
    async stop() {
      try {
        await halt();
        if (!vad.heardSpeech() || !rec.uri) return '';
        return await transcribeFile(rec.uri, cfg, h.onSlowTranscribe, 'speech.m4a', 90000, controller.signal);
      } catch (e: any) {
        // keep a copy of the take (the recorder reuses its file) so the caller can retry it later
        try {
          if (controller.signal.aborted || !rec.uri) throw e;
          const keep = new File(Paths.cache, `dictation-${Date.now()}.m4a`);
          await new File(rec.uri).copy(keep);
          e.audioUri = keep.uri;
        } catch {}
        if (!controller.signal.aborted) throw e;
        throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      } finally { cleanup(); }
    },
    cancel() {
      controller.abort();
      cleanup();
      halt().catch(() => {});
    },
  };
}

export async function transcribeFile(uri: string, cfg: WhisperCfg, onSlow?: () => void, name = 'speech.m4a', timeoutMs = 90000, parent?: AbortSignal): Promise<string> {
  return withBackgroundWork('Transcribing audio', () => transcribeFileImpl(uri, cfg, onSlow, name, timeoutMs, parent));
}

async function transcribeFileImpl(uri: string, cfg: WhisperCfg, onSlow?: () => void, name = 'speech.m4a', timeoutMs = 90000, parent?: AbortSignal): Promise<string> {
  const form = new FormData();
  // global fetch is expo/fetch here: it takes expo-file-system Files (Blobs), not RN's {uri,name,type} parts
  form.append('file', new File(uri) as unknown as Blob, name);
  form.append('model', cfg.whisperModel);
  form.append('response_format', 'json');
  const slow = setTimeout(() => onSlow?.(), 3000);
  const deadline = requestDeadline(timeoutMs, parent);
  const signal = deadline.signal;
  try {
    let r: Response;
    try {
      r = await authFetch(`${trimUrl(cfg.whisperUrl)}/audio/transcriptions`, { method: 'POST', body: form, signal });
    } catch (e) {
      if (parent?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      if (__DEV__) console.warn('[stt] upload failed', uri, e);
      throw new Error(signal.aborted ? 'The speech server took too long' : "Can't reach the speech server");
    }
    if (!r.ok) {
      const detail = await r
        .json()
        .then((j) => String(j?.error?.message ?? j?.detail ?? j?.error ?? ''))
        .catch(() => '');
      if (r.status === 413) throw new Error('Audio is too large for the speech server');
      throw new Error(`Transcription failed (HTTP ${r.status})${detail ? `: ${detail.slice(0, 120)}` : ''}`);
    }
    return (((await r.json()).text ?? '') as string).trim();
  } finally {
    clearTimeout(slow);
    deadline.dispose();
  }
}

/** Loads the Whisper model on the server ahead of the first real utterance (cold start is ~30s). */
export async function warmWhisper(cfg: WhisperCfg, onSlow?: () => void) {
  const a = Asset.fromModule(require('../../assets/silence.wav'));
  await a.downloadAsync();
  await transcribeFile(a.localUri ?? a.uri, cfg, onSlow, 'silence.wav');
}

export async function listWhisperModels(url: string): Promise<string[]> {
  const r = await authFetch(`${trimUrl(url)}/models`, { signal: timeoutSignal(8000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return ((await r.json()).data ?? []).map((m: any) => m.id as string).filter((id: string) => /whisper/i.test(id));
}
