import { useAudioRecorder } from 'expo-audio';
import { File } from 'expo-file-system';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Linking } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';

import { startStt, type SttSession, transcribeFile, warmWhisper, WHISPER_RECORDING } from '@/lib/stt';
import { useApp } from '@/store/app';
import { toast } from '@/store/ui';

/** failed: transcription failed but the recording was kept (`keepFailed`); `stop()` retries it, `cancel()` discards it */
export type SttState = 'idle' | 'listening' | 'transcribing' | 'failed';

/** Speech-to-text for the composer and Call mode, over either engine (Settings → Speech to text). */
export function useStt(opts: { onEndOfSpeech?: () => void; onError?: (e: Error) => void; keepFailed?: boolean; background?: boolean } = {}) {
  const s = useApp((x) => x.settings);
  const recorder = useAudioRecorder(WHISPER_RECORDING);
  const [state, setState] = useState<SttState>('idle');
  const [partial, setPartial] = useState('');
  const [slow, setSlow] = useState(false);
  const level = useSharedValue(0);
  const session = useRef<SttSession | null>(null);
  const inFlight = useRef<SttSession | null>(null);
  const request = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const alive = useRef(true);
  const starting = useRef(false);
  const valid = (g: number) => alive.current && generation.current === g;
  /** a Whisper take whose transcription failed (e.g. offline), kept for a retry */
  const held = useRef<string | null>(null);
  const endRef = useRef(opts.onEndOfSpeech);
  const errRef = useRef(opts.onError);
  useEffect(() => {
    endRef.current = opts.onEndOfSpeech;
    errRef.current = opts.onError;
  });
  const cfg = { whisperUrl: s.whisperUrl, whisperModel: s.whisperModel };

  function drop() {
    if (held.current) {
      try {
        new File(held.current).delete();
      } catch {}
    }
    held.current = null;
    setState('idle');
  }

  function cancelSession() {
    generation.current++;
    request.current?.abort();
    request.current = null;
    inFlight.current?.cancel();
    inFlight.current = null;
    session.current?.cancel();
    session.current = null;
    level.set(0);
    setState('idle');
    setPartial('');
  }

  const start = useCallback(
    async (autoEnd = false) => {
      if (session.current) return true;
      if (starting.current || inFlight.current) return false;
      starting.current = true;
      const g = ++generation.current;
      const controller = request.current = new AbortController();
      if (held.current) drop();
      setPartial('');
      setSlow(false);
      try {
        const started = await startStt(
          s.sttEngine,
          cfg,
          {
            autoEnd,
            background: opts.background,
            signal: controller.signal,
            onPartial: (text) => { if (valid(g)) setPartial(text); },
            onLevel: (v) => { if (valid(g)) level.set(v); },
            onEndOfSpeech: () => { if (valid(g)) endRef.current?.(); },
            onSlowTranscribe: () => { if (valid(g)) setSlow(true); },
            onError: (e) => {
              if (!valid(g)) return;
              cancelSession();
              if (errRef.current) errRef.current(e);
              else toast(e.message || 'Speech recognition failed', { kind: 'error' });
            },
          },
          recorder,
        );
        if (!valid(g)) { started.cancel(); return false; }
        session.current = started;
        setState('listening');
        return true;
      } catch (e: any) {
        if (!valid(g) || controller.signal.aborted) return false;
        const denied = /permission/i.test(e?.message ?? '');
        toast(denied ? 'Microphone access is off' : (e?.message ?? "Couldn't start the microphone"), {
          kind: 'error',
          action: denied ? { label: 'Open settings', onPress: () => Linking.openSettings() } : undefined,
        });
        return false;
      } finally { starting.current = false; }
    },
    [opts.background, s.sttEngine, s.whisperUrl, s.whisperModel, recorder], // eslint-disable-line react-hooks/exhaustive-deps
  );

  async function retry() {
    const g = ++generation.current;
    const controller = request.current = new AbortController();
    const uri = held.current!;
    setState('transcribing');
    try {
      const text = await transcribeFile(uri, cfg, () => { if (valid(g)) setSlow(true); }, 'speech.m4a', 90000, controller.signal);
      if (!valid(g)) return '';
      drop();
      return text;
    } catch (e: any) {
      if (!valid(g) || controller.signal.aborted) return '';
      toast(e?.message ?? 'Transcription failed', { kind: 'error' });
      setState('failed');
      return '';
    } finally {
      if (valid(g)) { request.current = null; setSlow(false); }
    }
  }

  /** Resolves the transcript; '' when nothing was said or it failed (then, with `keepFailed`, state is 'failed'). */
  const stop = useCallback(async () => {
    if (held.current) return retry();
    const sess = session.current;
    const g = generation.current;
    session.current = null;
    if (!sess) return '';
    inFlight.current = sess;
    if (s.sttEngine === 'whisper') setState('transcribing');
    try {
      const text = await sess.stop();
      return valid(g) ? text : '';
    } catch (e: any) {
      if (!valid(g)) { if (e?.audioUri) { try { new File(e.audioUri).delete(); } catch {} } return ''; }
      toast(e?.message ?? 'Transcription failed', { kind: 'error' });
      if (opts.keepFailed && e?.audioUri) held.current = e.audioUri;
      return '';
    } finally {
      if (inFlight.current === sess) inFlight.current = null;
      if (valid(g)) {
        request.current = null;
        level.set(0);
        setState(held.current ? 'failed' : 'idle');
        setSlow(false);
      }
    }
  }, [s.sttEngine, s.whisperUrl, s.whisperModel, level, opts.keepFailed]); // eslint-disable-line react-hooks/exhaustive-deps

  const cancel = useCallback(() => { cancelSession(); if (held.current) drop(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** a failed take is being kept for retry */
  const holding = useCallback(() => !!held.current, []);

  const warm = useCallback(() => {
    if (s.sttEngine === 'whisper') warmWhisper(cfg).catch(() => {});
  }, [s.sttEngine, s.whisperUrl, s.whisperModel]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(
    () => {
      alive.current = true;
      return () => {
        alive.current = false;
        // This is a generation counter, not a DOM ref; invalidate the current operation on teardown.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        generation.current++;
        request.current?.abort();
        inFlight.current?.cancel();
        session.current?.cancel();
        try {
          if (held.current) new File(held.current).delete();
        } catch {}
      };
    },
    [],
  );

  return { state, partial, slow, level, engine: s.sttEngine, start, stop, cancel, warm, holding };
}
