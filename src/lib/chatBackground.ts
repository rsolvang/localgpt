import './backgroundRuntime';

import { NativeModule, requireOptionalNativeModule } from 'expo';

export type WorkKind = 'data' | 'playback' | 'microphone';
const KIND: Record<WorkKind, number> = { data: 1, playback: 2, microphone: 4 };

declare class ChatBackgroundModule extends NativeModule {
  start(kinds: number, title: string): void;
  stop(): void;
}

const native = requireOptionalNativeModule<ChatBackgroundModule>('ChatBackground');
const active = new Map<symbol, { kind: WorkKind; title: string }>();

function sync() {
  try {
    if (!active.size) return native?.stop();
    let kinds = 0;
    for (const work of active.values()) kinds |= KIND[work.kind];
    const work = [...active.values()];
    const title = (work.find((w) => w.kind === 'microphone') ?? work.find((w) => w.kind === 'playback') ?? work[0]).title;
    native?.start(kinds, title);
  } catch {
    // Unsupported binaries or Android denying a background start still allow normal foreground work.
  }
}

/** Acquire before asynchronous work; overlapping operations share one service and release independently. */
export function keepWorkRunning(title: string, kind: WorkKind = 'data'): () => void {
  const token = Symbol();
  active.set(token, { title, kind });
  sync();
  return () => {
    if (active.delete(token)) sync();
  };
}

export const keepReplyRunning = () => keepWorkRunning('Generating response');

export async function withBackgroundWork<T>(title: string, work: () => Promise<T>, kind: WorkKind = 'data'): Promise<T> {
  const release = keepWorkRunning(title, kind);
  try { return await work(); } finally { release(); }
}
