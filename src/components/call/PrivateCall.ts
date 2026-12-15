import type { TurnUpdate } from '@/lib/agent';
import type { Message } from '@/lib/db';
import type { Live } from '@/store/chat';

/** Private storage and lifetime, shared by both voice engines. */
export type PrivateCall = {
  messages: Message[];
  live?: Live;
  model?: string;
  valid: () => boolean;
  runNative: <T>(work: () => Promise<T>) => Promise<T>;
  send: (text: string, onUpdate: (update: TurnUpdate) => void) => Promise<Message | undefined>;
  stop: () => void;
  instructions: () => Promise<string>;
  saveTurn: (user: string, reply: string, stopped: boolean) => Promise<void>;
  end: () => void;
};
