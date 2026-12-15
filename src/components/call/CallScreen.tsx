import { requestNotificationPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';

import { useStt } from '@/components/useStt';
import { setAudioMode } from '@/lib/audioMode';
import { callReducer, type CallEvent, type CallState } from '@/lib/callMachine';
import { callNotification } from '@/lib/callNotification';
import { hx } from '@/lib/haptics';
import { prettyModel } from '@/lib/llm';
import { createSentenceStream } from '@/lib/sentences';
import { toSpeakable } from '@/lib/speechText';
import { stopSpeaking, TtsQueue } from '@/lib/tts';
import { useApp } from '@/store/app';
import { sendMessage, stop, useChat } from '@/store/chat';

import type { PrivateCall } from './PrivateCall';
import { ttsCfg } from '../chat/MessageActions';
import { CallView, useCallNotification } from './CallView';

/**
 * Hands-free voice conversation: listen → (transcribe) → think → speak sentence by sentence → listen.
 * Turns land in the chat like typed messages.
 */
export function CallScreen({ initialChatId, privateCall }: { initialChatId: string | null; privateCall?: PrivateCall }) {
  const engine = useApp((s) => s.settings.sttEngine);
  const ttsEngine = useApp((s) => s.settings.ttsEngine);
  const [state, rawDispatch] = useReducer((s: CallState, e: CallEvent) => callReducer(s, e, { engine }), 'connecting');
  const stateRef = useRef(state);
  stateRef.current = state;
  // Mute is the user's microphone only: it never touches the reply or its audio, so it's a flag beside the machine.
  const [muted, setMuted] = useState(false);
  const mutedRef = useRef(false);
  mutedRef.current = muted;
  const shown: CallState = muted && state === 'listening' ? 'muted' : state;
  const dispatch = useCallback((e: CallEvent) => rawDispatch(e), []);
  const [caption, setCaption] = useState('');
  const [notifying, setNotifying] = useState(false); // the ongoing call notification is up
  const chatId = useRef(initialChatId);
  const [cid, setCid] = useState(initialChatId); // chatId.current, mirrored so the transcript re-renders once a new chat exists
  const adapter = useRef(privateCall);
  useEffect(() => { adapter.current = privateCall; }, [privateCall]);
  const tts = useRef<TtsQueue | null>(null);
  const ttsLevel = useSharedValue(0);
  const orbLevel = useSharedValue(0);

  const endOfSpeech = useRef<() => void>(() => {});
  const stt = useStt({
    onEndOfSpeech: () => endOfSpeech.current(),
    onError: (e) => {
      setCaption(/network|server/i.test(e.message) ? "Speech recognition can't reach its service" : e.message || "Couldn't hear you");
      dispatch({ type: 'fail', message: e.message });
    },
  });
  // re-arm the mic when an utterance came back empty (state stays 'listening', so no effect fires)
  const relisten = () => setTimeout(() => stateRef.current === 'listening' && !mutedRef.current && stt.start(true), 250);

  // feed the orb from whichever side is talking
  useEffect(() => {
    const h = setInterval(() => {
      const s = stateRef.current;
      orbLevel.set(s === 'listening' && !mutedRef.current ? stt.level.value : s === 'speaking' ? ttsLevel.value : 0);
    }, 33);
    return () => clearInterval(h);
  }, [orbLevel, stt.level, ttsLevel]);

  // Bumped by hang-up, mute and interrupt. Async work (a pending transcription, a reply) checks it before
  // acting, so nothing is sent or spoken for a turn the user already abandoned.
  const gen = useRef(0);
  const live = (g: number) => gen.current === g && (!adapter.current || adapter.current.valid());

  const haltReply = useCallback(() => {
    gen.current++;
    if (adapter.current) adapter.current.stop();
    else if (chatId.current) stop(chatId.current);
    tts.current?.stop();
    tts.current = null;
    ttsLevel.set(0);
  }, [ttsLevel]);

  const ask = useCallback(
    async (text: string, g: number) => {
      if (!live(g)) return;
      setCaption('');
      const q = new TtsQueue(ttsCfg);
      tts.current = q;
      let started = false;
      q.onLevel = (v) => ttsLevel.set(v);
      q.onState = (s) => {
        if (s === 'playing' && !started && tts.current === q) {
          started = true;
          dispatch({ type: 'firstAudio' });
        }
      };
      q.onDrained = () => tts.current === q && dispatch({ type: 'ttsDrained' });
      q.onError = () => tts.current === q && setCaption("Can't reach the voice server");
      const sentences = createSentenceStream();
      let said = 0;
      const speak = (parts: string[]) =>
        parts
          .map(toSpeakable)
          .filter(Boolean)
          .forEach((p) => q.enqueue(p));
      try {
        const onUpdate: NonNullable<Parameters<typeof sendMessage>[0]['onUpdate']> = (u) => {
          if (tts.current !== q || !live(g)) return;
          setCaption(u.phase === 'searching' ? 'Searching the web…' : '');
          if (u.content.length > said) {
            speak(sentences.push(u.content.slice(said)));
            said = u.content.length;
          }
        };
        let last;
        if (adapter.current) last = await adapter.current.send(text, onUpdate);
        else {
          const r = await sendMessage({
            chatId: chatId.current,
            text,
            call: true,
            onUpdate,
          });
          if (!chatId.current) {
            chatId.current = r.chatId;
            setCid(r.chatId);
            if (!initialChatId) useChat.setState({ newChatId: r.chatId });
          }
          await r.done;
          if (tts.current !== q) return;
          last = useChat.getState().byChat[r.chatId]?.at(-1);
        }
        if (!live(g) || tts.current !== q) return;
        if (last?.status === 'error') {
          q.stop();
          setCaption(last.meta?.errorKind === 'network' ? "Can't reach your server. Check your network connection." : (last.error ?? 'Something went wrong'));
          return dispatch({ type: 'fail', message: last.error ?? '' });
        }
        speak(sentences.flush());
        q.finish();
      } catch (e: any) {
        if (!live(g)) return;
        q.stop();
        setCaption(e?.message ?? 'Something went wrong');
        dispatch({ type: 'fail', message: String(e) });
      }
    },
    [dispatch, initialChatId, ttsLevel],
  );

  // when the speaker stops talking
  endOfSpeech.current = async () => {
    if (stateRef.current !== 'listening' || mutedRef.current) return;
    const g = gen.current;
    hx.tick();
    if (engine === 'whisper') {
      dispatch({ type: 'speechEnd', text: '' });
      const text = await stt.stop();
      if (!live(g)) return; // hung up or muted while the clip was uploading
      dispatch({ type: 'transcribed', text }); // empty → back to 'listening', whose effect restarts the mic
      if (text.trim()) ask(text.trim(), g);
    } else {
      const text = await stt.stop();
      if (!live(g)) return;
      dispatch({ type: 'speechEnd', text });
      if (text.trim()) ask(text.trim(), g);
      else relisten(); // state stays 'listening', so re-arm the recognizer ourselves
    }
  };

  // mount / unmount
  useEffect(() => {
    activateKeepAwakeAsync('call').catch(() => {});
    stopSpeaking();
    stt.warm();
    hx.light();
    // The call keeps going when the user switches apps. Android runs background mic capture in a
    // foreground service whose notification needs POST_NOTIFICATIONS (13+); without it expo-audio
    // refuses to record at all, so only opt in when granted. Settle the mode before the first turn.
    let alive = true;
    const prepare = async () => {
      const bg = !adapter.current && (Platform.OS !== 'android' || !!(await requestNotificationPermissionsAsync().catch(() => null))?.granted);
      // the call notification runs a microphone foreground service, which may only start once the mic is granted
      const mic = !!(await requestRecordingPermissionsAsync().catch(() => null))?.granted;
      const notify = !adapter.current && !!callNotification && mic;
      if (!alive) return;
      if (!mic) return dispatch({ type: 'fail', message: 'mic' });
      if (notify) callNotification?.start('Call with localGPT', 'Tap to return');
      setNotifying(notify);
      await setAudioMode({ allowsRecording: true, interruptionMode: 'doNotMix', shouldRouteThroughEarpiece: false, allowsBackgroundRecording: bg });
      if (alive) dispatch({ type: 'ready' });
    };
    (adapter.current ? adapter.current.runNative(prepare) : prepare()).catch(() => { if (alive) dispatch({ type: 'fail', message: 'mic' }); });
    return () => {
      alive = false;
      stt.cancel();
      haltReply();
      deactivateKeepAwake('call');
      setAudioMode({ allowsRecording: false, allowsBackgroundRecording: false });
      callNotification?.stop();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const model = useApp((s) => (cid ? s.chats.find((x) => x.id === cid)?.model : undefined) ?? s.settings.model ?? s.server?.model);
  useCallNotification(notifying, cid, model ? prettyModel(model) : 'localGPT', privateCall?.end);

  // listening runs the mic
  useEffect(() => {
    if (state === 'listening') {
      if (muted) stt.cancel();
      else {
        const start = adapter.current ? adapter.current.runNative(() => stt.start(true)) : stt.start(true);
        start.then((ok) => {
          if (adapter.current && !adapter.current.valid()) return stt.cancel();
          if (!ok) dispatch({ type: 'fail', message: 'mic' });
        }).catch(() => stt.cancel());
      }
    }
    if (state !== 'connecting') hx.tick();
  }, [state, muted]); // eslint-disable-line react-hooks/exhaustive-deps

  const tapOrb = () => {
    const s = stateRef.current;
    if (s === 'listening') return mutedRef.current ? setMuted(false) : endOfSpeech.current();
    if (s === 'thinking' || s === 'speaking') {
      haltReply();
      hx.light();
      dispatch({ type: 'tapOrb' });
    }
    if (s === 'error') {
      setCaption('');
      dispatch({ type: 'retry' });
    }
  };

  const toggleMute = () => {
    if (!muted) stt.cancel(); // drop any half-heard utterance; the reply (if any) keeps going
    setMuted(!muted);
  };

  const sub =
    caption ||
    (state === 'listening'
      ? muted
        ? 'Tap the orb to unmute'
        : stt.partial || (engine === 'whisper' ? '' : ' ')
      : state === 'speaking'
        ? 'Tap to interrupt'
        : state === 'error'
          ? 'Tap to try again'
          : '');

  return (
    <CallView
      state={shown}
      level={orbLevel}
      sub={sub}
      muted={muted}
      chatId={privateCall ? null : cid}
      privateCall={privateCall}
      voicePicker={ttsEngine === 'kokoro'}
      onTapOrb={tapOrb}
      onToggleMute={toggleMute}
    />
  );
}
