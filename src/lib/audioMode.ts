import { type AudioMode, setAudioModeAsync } from 'expo-audio';

// expo-audio replaces the whole mode on every call (omitted fields fall back to false), so a partial
// update from dictation would silently drop the call's background flags. Merge into one shared mode.
let mode: Partial<AudioMode> = { playsInSilentMode: true, shouldPlayInBackground: true };

export function setAudioMode(patch: Partial<AudioMode>) {
  mode = { ...mode, ...patch };
  return setAudioModeAsync(mode).catch(() => {});
}
