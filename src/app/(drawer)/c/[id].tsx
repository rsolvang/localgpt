import { useLocalSearchParams } from 'expo-router';

import { ChatScreen } from '@/components/chat/ChatScreen';

export default function ChatRoute() {
  const { id, m } = useLocalSearchParams<{ id: string; m?: string }>();
  return <ChatScreen key={id} chatId={id} highlightId={m} />;
}
