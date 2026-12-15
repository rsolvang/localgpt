import { router } from 'expo-router';
import { useEffect } from 'react';
import type { Message } from '@/lib/db';
import { useApp } from '@/store/app';
import { deleteWithUndo, editAndResend, loadMessages, regenerate, sendMessage, stop, useChat } from '@/store/chat';
import { ChatFlow } from './ChatFlow';
import { ChatHeader } from './ChatHeader';
const NONE: Message[] = [];
export function ChatScreen({ chatId, highlightId, onCreated }: { chatId: string | null; highlightId?: string; onCreated?: (id: string) => void }) {
  const ready = useApp((s) => s.ready);
  const messages = useChat((s) => chatId ? s.byChat[chatId] : undefined) ?? NONE;
  const live = useChat((s) => chatId ? s.live[chatId] : undefined);
  useEffect(() => { if (chatId && ready) loadMessages(chatId); }, [chatId, ready]);
  return <ChatFlow messages={messages} live={live} highlightId={highlightId}
    header={(scrollY) => <ChatHeader chatId={chatId} scrollY={scrollY} />}
    onSend={async (text, drafts, tool) => { const r = await sendMessage({ chatId, text, drafts, forceImage: tool === 'image' }); if (!chatId) onCreated?.(r.chatId); }}
    onStop={() => { if (chatId) stop(chatId); }}
    onCall={() => router.push({ pathname: '/call/[id]', params: { id: chatId ?? 'new' } })}
    onEdit={(m, text) => { editAndResend(m.chatId, m.id, text); }}
    onRegenerate={(m) => { regenerate(m.chatId, m.id); }}
    onDelete={(m) => deleteWithUndo(m.chatId, m.id)} />;
}
