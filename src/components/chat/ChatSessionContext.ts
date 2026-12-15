import { createContext } from 'react';

/** Temporary native interactions and tool screens owned by a private chat session. */
export type ChatSession = { private: true; valid: () => boolean; runNative: <T>(work: () => Promise<T>) => Promise<T>; openBrowser: () => void; openChat: (id: string) => void };
export const ChatSessionContext = createContext<ChatSession | null>(null);
