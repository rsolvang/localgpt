import * as SecureStore from 'expo-secure-store';

import type { ConnectionProfile } from './connection';
import { type DB, getSetting, setSetting } from './db';
import type { SearchProvider } from './search';
import type { SttEngine } from './stt';
import type { TtsEngine } from './tts';

export interface Settings {
  /** how the phone reaches the model server; null until set up on the Connect screen */
  connection: ConnectionProfile | null;
  /** chat server root, written only from `connection`; '' before setup */
  serverUrl: string;
  /** null = server default */
  model: string | null;
  systemPrompt: string;
  temperature: number;
  searchProvider: SearchProvider;
  ttsEngine: TtsEngine;
  ttsUrl: string;
  voice: string;
  speed: number;
  sttEngine: SttEngine;
  whisperUrl: string;
  whisperModel: string;
  /** Call mode: 'pipeline' = speech to text → chat model → text to speech; 'realtime' = one speech-to-speech model */
  voiceEngine: VoiceEngine;
  /** realtime WebSocket of the speech-to-speech server */
  speechToSpeechUrl: string;
  /** ComfyUI; empty = image generation off */
  imageUrl: string;
  /** browser agent; empty = browse tool off */
  browserUrl: string;
  /** code sandbox (server/code-runner); empty = run_code tool off */
  codeUrl: string;
  /** share server (server/share) for public chat links; empty = sharing off */
  shareUrl: string;
  /** EmbeddingGemma service for past-chat search; empty = keyword search only */
  embeddingUrl: string;
  /** Automatically retrieve earlier chat context before replies, plus optional follow-up tool search. */
  pastChats: boolean;
  haptics: boolean;
  /** learn and use long-term memories about the user */
  memory: boolean;
  theme: 'system' | 'dark' | 'light';
  /** fingerprint / device-credential lock on open and after time in the background */
  biometricLock: boolean;
  /** seconds in the background before the lock comes back */
  lockAfter: number;
}

export type VoiceEngine = 'pipeline' | 'realtime';

export const SPEEDS = [1, 1.5, 2, 3];
export const LOCK_AFTER = [0, 60, 300];

export const DEFAULT_SETTINGS: Settings = {
  connection: null,
  serverUrl: '',
  model: null,
  systemPrompt: '',
  temperature: 0.7,
  searchProvider: 'off',
  ttsEngine: 'device',
  ttsUrl: '',
  voice: 'af_heart',
  speed: 1,
  sttEngine: 'android',
  whisperUrl: '',
  whisperModel: 'deepdml/faster-whisper-large-v3-turbo-ct2',
  voiceEngine: 'pipeline',
  speechToSpeechUrl: '',
  imageUrl: '',
  browserUrl: '',
  codeUrl: '',
  shareUrl: '',
  embeddingUrl: '',
  pastChats: false,
  haptics: true,
  memory: false,
  theme: 'system',
  biometricLock: false,
  lockAfter: 60,
};

export async function loadSettings(db: DB): Promise<Settings> {
  const out = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    const raw = await getSetting(db, k);
    if (raw === null) continue;
    try {
      out[k] = JSON.parse(raw);
    } catch {}
  }
  // Snap a stored speed that is no longer an option to the nearest one.
  const sp = Number(out.speed);
  out.speed = Number.isFinite(sp) ? SPEEDS.reduce((a, b) => (Math.abs(b - sp) < Math.abs(a - sp) ? b : a)) : 1;
  if (!LOCK_AFTER.includes(out.lockAfter as number)) out.lockAfter = DEFAULT_SETTINGS.lockAfter;
  return out as unknown as Settings;
}

export const saveSetting = <K extends keyof Settings>(db: DB, k: K, v: Settings[K]) => setSetting(db, k, JSON.stringify(v));

/** Kept in Android's keystore-backed SecureStore, never in the database. `connectionSecret`: gateway device token or direct API key. */
export type SecretKey = `${Exclude<SearchProvider, 'off'>}Key` | 'shareToken' | `connectionSecret.${string}`;
export const getSecret = async (k: SecretKey) => (await SecureStore.getItemAsync(k)) ?? '';
export const setSecret = (k: SecretKey, v: string) => (v ? SecureStore.setItemAsync(k, v) : SecureStore.deleteItemAsync(k));
export const secretFor = (p: SearchProvider): SecretKey | null => (p === 'off' ? null : `${p}Key`);
