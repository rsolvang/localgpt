import { ChatScreen } from '@/components/chat/ChatScreen';
import { useChat } from '@/store/chat';

/** New chat. After the first send it keeps hosting that chat so the keyboard and composer stay put. */
export default function NewChat() {
  const id = useChat((s) => s.newChatId);
  return <ChatScreen chatId={id} onCreated={(newChatId) => useChat.setState({ newChatId })} />;
}
