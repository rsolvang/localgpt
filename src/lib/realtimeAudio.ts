import { NativeModule, requireOptionalNativeModule } from 'expo';

declare class RealtimeAudioModule extends NativeModule<{
  /** base64 PCM16 LE mono chunk at the startMic rate, and its level in dBFS */
  onMic(e: { audio: string; db: number }): void;
  onMicError(e: { message: string }): void;
  /** 0..1 */
  onPlaybackLevel(e: { level: number }): void;
  /** everything played has finished (not sent after flush) */
  onPlaybackEnd(): void;
}> {
  /** communication mode (echo cancellation), audio focus, speaker or headset routing */
  begin(): void;
  /** stops mic and playback and restores the audio mode */
  end(): void;
  startMic(sampleRate: number, chunkMs: number): void;
  stopMic(): void;
  /** queues base64 PCM16 LE mono for gapless playback */
  play(audio: string, sampleRate: number): void;
  /** drops all queued and buffered playback (barge-in) */
  flush(): void;
}

/** Full-duplex PCM for speech-to-speech calls (modules/realtime-audio). Null where it isn't built in (iOS, Expo Go, tests). */
export const realtimeAudio = requireOptionalNativeModule<RealtimeAudioModule>('RealtimeAudio');

/** Calls use speech to speech only when it's chosen, has a URL, and this build has the audio module; otherwise the chat-model pipeline. */
export const realtimeCalls = (s: { voiceEngine: string; speechToSpeechUrl: string }) =>
  !!realtimeAudio && s.voiceEngine === 'realtime' && !!s.speechToSpeechUrl.trim();
