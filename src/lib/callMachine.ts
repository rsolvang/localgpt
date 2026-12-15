import type { SttEngine } from './stt';

export type CallState = 'connecting' | 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'muted' | 'error';
export type CallEvent =
  | { type: 'ready' }
  | { type: 'speechEnd'; text: string }
  | { type: 'transcribed'; text: string }
  | { type: 'firstAudio' }
  | { type: 'ttsDrained' }
  | { type: 'tapOrb' }
  | { type: 'fail'; message: string }
  | { type: 'retry' };

/** Pure Call-mode transitions; CallScreen runs the side effects for each state. Unlisted events are ignored. */
export function callReducer(s: CallState, e: CallEvent, ctx: { engine: SttEngine }): CallState {
  if (e.type === 'fail') return 'error';
  switch (s) {
    case 'connecting':
      return e.type === 'ready' ? 'listening' : s;
    case 'listening':
      if (e.type !== 'speechEnd') return s;
      if (ctx.engine === 'whisper') return 'transcribing'; // text arrives after upload
      return e.text.trim() ? 'thinking' : 'listening';
    case 'transcribing':
      return e.type === 'transcribed' ? (e.text.trim() ? 'thinking' : 'listening') : s;
    case 'thinking':
      if (e.type === 'firstAudio') return 'speaking';
      if (e.type === 'tapOrb' || e.type === 'ttsDrained') return 'listening'; // interrupt, or nothing to say
      return s;
    case 'speaking':
      return e.type === 'ttsDrained' || e.type === 'tapOrb' ? 'listening' : s;
    case 'muted': // display-only: CallScreen shows it while the mic is muted and idle
      return s;
    case 'error':
      return e.type === 'retry' ? 'listening' : s;
  }
}
