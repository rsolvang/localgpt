import { requestNotificationPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';

import type { CallState } from '@/lib/callMachine';
import { callNotification } from '@/lib/callNotification';
import { hostOf } from '@/lib/citations';
import { hx } from '@/lib/haptics';
import { prettyModel } from '@/lib/llm';
import { CONTEXT_TOKENS, pcmWav, RealtimeConversation, realtimeHttpBase, RealtimeTranscriber } from '@/lib/realtime';
import { realtimeAudio } from '@/lib/realtimeAudio';
import { transcribeFile } from '@/lib/stt';
import { stopSpeaking } from '@/lib/tts';
import { createVad, dbToLevel } from '@/lib/vad';
import { useApp } from '@/store/app';
import { saveVoiceTurn, useChat, voiceInstructions } from '@/store/chat';

import type { PrivateCall } from './PrivateCall';
import { CallView, useCallNotification } from './CallView';

const CHUNK_MS = 100;
/** chunks kept from before speech is confirmed, so the first syllable isn't cut off */
const PREROLL = 5;
/** end of turn; shorter than dictation's, since the reply starts ~100 ms after it */
const TURN_VAD = { silenceMs: 1100 };
/** talking over the reply: stricter than the turn VAD, so echo the canceller lets through doesn't cut the reply off */
const BARGE_VAD = { thresholdDb: -38, marginDb: 15, minSpeechMs: 350 };
/** a barge-in that never turns into confirmed speech is dropped after this long */
const FALSE_START_MS = 1500;
/** the reply voiceSystemPrompt asks for when a turn had no words */
const NOTHING_HEARD = /^(sorry, )?i didn.t catch that\b/i;
/** start a fresh session, seeded with the chat so far, once the context is this full */
const ROLLOVER = CONTEXT_TOKENS * 0.75;

/** one spoken exchange, from the end of the user's turn until the server's response.done */
type Turn = { heard: Promise<string>; reply: string };

/** The user's words for the chat when the speech-to-speech server has no slot for a transcription socket. */
async function whisperTurn(chunks: string[], rate: number): Promise<string> {
  const { whisperUrl, whisperModel } = useApp.getState().settings;
  if (!whisperUrl.trim() || !chunks.length) return '';
  const f = new File(Paths.cache, `turn-${Date.now()}.wav`);
  try {
    f.create({ overwrite: true });
    f.write(pcmWav(chunks, rate));
    return (await transcribeFile(f.uri, { whisperUrl, whisperModel }, undefined, 'speech.wav', 30000)).trim();
  } catch {
    return '';
  } finally {
    try {
      f.delete();
    } catch {}
  }
}

/**
 * Call mode over a speech-to-speech model: the mic streams straight to the model and its voice streams back.
 * The server has no VAD, so end of turn and barge-in are decided here from mic levels.
 */
export function RealtimeCallScreen({ initialChatId, privateCall }: { initialChatId: string | null; privateCall?: PrivateCall }) {
  const url = useApp((s) => s.settings.speechToSpeechUrl);
  const [state, setStateRaw] = useState<CallState>('connecting');
  const stateRef = useRef(state);
  const setState = (s: CallState) => {
    stateRef.current = s; // mic events in the same tick must see it
    setStateRaw(s);
  };
  const [muted, setMutedRaw] = useState(false);
  const mutedRef = useRef(false);
  const setMuted = (m: boolean) => {
    mutedRef.current = m;
    setMutedRaw(m);
  };
  const [caption, setCaption] = useState('');
  const [model, setModel] = useState('');
  const [notifying, setNotifying] = useState(false);
  const chatId = useRef(initialChatId);
  const [cid, setCid] = useState(initialChatId);
  const adapter = useRef(privateCall);
  useEffect(() => { adapter.current = privateCall; }, [privateCall]);
  const level = useSharedValue(0);

  const e = useRef({
    alive: true,
    conv: null as RealtimeConversation | null,
    stt: null as RealtimeTranscriber | null,
    vad: createVad(TURN_VAD),
    barge: createVad(BARGE_VAD),
    preroll: [] as { audio: string; db: number; t: number }[],
    /** the current utterance is streaming to the server, since `sentAt`; its chunks, for Whisper */
    sending: false,
    sentAt: 0,
    utterance: [] as string[],
    /** the transcription socket didn't open (single-slot server): don't wait for it again this call */
    noSttSocket: false,
    /** turns waiting for their response.done, oldest first (the one being answered) */
    turns: [] as Turn[],
    playing: false,
    rollover: false,
    saving: Promise.resolve(),
  }).current;

  const send = (audio: string) => {
    e.conv?.append(audio);
    if (e.stt) e.stt.append(audio);
    else e.utterance.push(audio);
  };

  const resetListen = () => {
    e.vad = createVad(TURN_VAD);
    e.barge = createVad(BARGE_VAD);
    e.sending = false;
    e.utterance = [];
  };

  const dropUtterance = () => {
    if (e.sending) {
      e.conv?.clear();
      e.stt?.clear();
    }
    resetListen();
  };

  const persist = (turn: Turn, reply: string, stopped: boolean) => {
    e.saving = e.saving
      .then(async () => {
        const user = await turn.heard;
        if (!user && (!reply || NOTHING_HEARD.test(reply))) return; // a false start, not a turn
        if (adapter.current) {
          if (adapter.current.valid()) await adapter.current.saveTurn(user, reply, stopped);
          return;
        }
        const id = await saveVoiceTurn(chatId.current, user, reply, stopped);
        if (!chatId.current) {
          chatId.current = id;
          setCid(id);
          if (!initialChatId) useChat.setState({ newChatId: id });
        }
      })
      .catch(() => {});
  };

  const fail = (message: string) => {
    realtimeAudio?.flush();
    e.playing = false;
    level.set(0);
    setCaption(message);
    setState('error');
    hx.error();
  };

  const backToListening = () => {
    resetListen();
    setState('listening');
    if (e.rollover) connect();
  };

  const connect = async () => {
    e.rollover = false;
    e.conv?.close();
    e.stt?.close();
    for (const t of e.turns.splice(0)) persist(t, t.reply, true);
    setState('connecting');
    const conv: RealtimeConversation = new RealtimeConversation(url, {
      onText: (d) => {
        if (e.conv === conv && e.turns[0]) e.turns[0].reply += d;
      },
      onAudio: (audio, rate) => {
        if (e.conv !== conv) return;
        realtimeAudio?.play(audio, rate);
        e.playing = true;
        if (stateRef.current === 'thinking') setState('speaking');
      },
      onResponseDone: (r) => {
        if (e.conv !== conv) return;
        const turn = e.turns.shift();
        if (!turn) return;
        const stopped = r.status !== 'completed';
        persist(turn, r.text || turn.reply, stopped);
        if (conv.used > ROLLOVER) e.rollover = true;
        const s = stateRef.current;
        if (!stopped && !e.turns.length && !e.playing && (s === 'thinking' || s === 'speaking')) backToListening();
      },
      onError: (m) => {
        if (e.conv !== conv) return;
        if (/context|n_ctx|too long|exceed/i.test(m)) connect();
        else setCaption(m);
      },
      onClose: () => e.conv === conv && fail(`Lost ${hostOf(realtimeHttpBase(url))}. Tap to reconnect`),
    });
    e.conv = conv;
    try {
      await e.saving; // the instructions carry the chat so far, including this call's turns
      const rates = await conv.connect({ instructions: await (adapter.current ? adapter.current.instructions() : voiceInstructions(chatId.current)) });
      if (e.conv !== conv || !e.alive) return conv.close();
      setModel(conv.model);
      e.stt = null;
      if (!e.noSttSocket) {
        const stt = new RealtimeTranscriber(url);
        await stt.connect().then(
          () => (e.stt = stt),
          () => (e.noSttSocket = true), // turns go to Whisper instead
        );
        if (e.conv !== conv || !e.alive) return stt.close();
      }
      realtimeAudio?.startMic(rates.input, CHUNK_MS);
      setCaption('');
      backToListening();
    } catch (err: any) {
      if (e.conv === conv) fail(err?.message ?? "Can't reach the voice server");
    }
  };

  const endTurn = () => {
    if (!e.sending || !e.conv) return;
    hx.tick();
    e.sending = false;
    e.conv.respond();
    e.turns.push({ heard: e.stt ? e.stt.commit() : whisperTurn(e.utterance, e.conv.rates.input), reply: '' });
    e.utterance = [];
    e.barge = createVad(BARGE_VAD);
    level.set(0);
    setState('thinking');
  };

  /** stops the reply; on barge-in the speech that triggered it becomes the start of the next turn */
  const interrupt = (bargeIn: boolean) => {
    realtimeAudio?.flush();
    e.conv?.cancel();
    e.playing = false;
    level.set(0);
    hx.light();
    resetListen();
    setState('listening');
    if (!bargeIn) return;
    e.sending = true;
    e.sentAt = Date.now();
    for (const p of e.preroll) {
      e.vad.feed(p.db, p.t);
      send(p.audio);
    }
  };

  const onMic = (audio: string, db: number) => {
    if (mutedRef.current || !e.conv) return;
    const t = Date.now();
    e.preroll.push({ audio, db, t });
    if (e.preroll.length > PREROLL) e.preroll.shift();
    const s = stateRef.current;
    if (s === 'thinking' || s === 'speaking') {
      if (e.barge.feed(db, t) === 'speaking') interrupt(true);
      return;
    }
    if (s !== 'listening') return;
    level.set(dbToLevel(db));
    const r = e.vad.feed(db, t);
    if (!e.sending) {
      if (r !== 'speaking') return;
      e.sending = true;
      e.sentAt = t;
      e.preroll.forEach((p) => send(p.audio)); // includes this chunk
      return;
    }
    send(audio);
    if (r === 'end' || r === 'timeout') endTurn();
    else if (!e.vad.heardSpeech() && t - e.sentAt > FALSE_START_MS) dropUtterance();
  };

  const micEvent = useEffectEvent(onMic);
  const micError = useEffectEvent(fail);
  const playbackEnd = useEffectEvent(() => {
    e.playing = false;
    if (stateRef.current === 'speaking' && !e.turns.length) backToListening();
  });
  useEffect(() => {
    const a = realtimeAudio;
    if (!a) return;
    const subs = [
      a.addListener('onMic', (m) => micEvent(m.audio, m.db)),
      a.addListener('onMicError', (m) => micError(m.message)),
      a.addListener('onPlaybackLevel', (m) => stateRef.current === 'speaking' && level.set(m.level)),
      a.addListener('onPlaybackEnd', () => playbackEnd()),
    ];
    return () => subs.forEach((s) => s.remove());
  }, [level]);

  useEffect(() => {
    activateKeepAwakeAsync('call').catch(() => {});
    stopSpeaking();
    hx.light();
    const prepare = async () => {
      if (!realtimeAudio) return fail('Speech to speech needs a fresh build of the app');
      if (!(await requestRecordingPermissionsAsync().catch(() => null))?.granted) return fail('Microphone access is off');
      // the call notification keeps the mic alive in the background; showing it needs POST_NOTIFICATIONS (13+)
      if (!adapter.current && Platform.OS === 'android') await requestNotificationPermissionsAsync().catch(() => null);
      if (!e.alive) return;
      if (!adapter.current) callNotification?.start('Call with localGPT', 'Tap to return');
      setNotifying(!adapter.current && !!callNotification);
      realtimeAudio.begin();
      connect();
    };
    (adapter.current ? adapter.current.runNative(prepare) : prepare()).catch(() => { if (e.alive) fail('Microphone access is off'); });
    return () => {
      e.alive = false;
      const conv = e.conv;
      e.conv = null;
      for (const turn of e.turns.splice(0)) persist(turn, turn.reply, true);
      conv?.close();
      e.stt?.close();
      realtimeAudio?.end();
      deactivateKeepAwake('call');
      callNotification?.stop();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useCallNotification(notifying, cid, model ? prettyModel(model) : 'localGPT', privateCall?.end);

  const tapOrb = () => {
    const s = stateRef.current;
    if (s === 'listening') return mutedRef.current ? setMuted(false) : endTurn();
    if (s === 'thinking' || s === 'speaking') return interrupt(false);
    if (s === 'error') {
      setCaption('');
      connect();
    }
  };

  const toggleMute = () => {
    if (!muted) {
      dropUtterance(); // the reply (if any) keeps going
      level.set(0);
    }
    setMuted(!muted);
  };

  const shown: CallState = muted && state === 'listening' ? 'muted' : state;
  const sub =
    caption ||
    (state === 'listening'
      ? muted
        ? 'Tap the orb to unmute'
        : ' '
      : state === 'speaking'
        ? 'Talk or tap to interrupt'
        : state === 'error'
          ? 'Tap to try again'
          : '');

  return <CallView state={shown} level={level} sub={sub} muted={muted} chatId={privateCall ? null : cid} privateCall={privateCall} onTapOrb={tapOrb} onToggleMute={toggleMute} />;
}
