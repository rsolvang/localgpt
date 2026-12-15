import { useLocalSearchParams } from 'expo-router';

import { CallScreen } from '@/components/call/CallScreen';
import { RealtimeCallScreen } from '@/components/call/RealtimeCallScreen';
import { useApp } from '@/store/app';

export default function CallRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const realtime = useApp((s) => s.settings.voiceEngine === 'realtime' && !!s.settings.speechToSpeechUrl.trim()); // no URL: the chat-model pipeline
  const chatId = id === 'new' ? null : id;
  return realtime ? <RealtimeCallScreen initialChatId={chatId} /> : <CallScreen initialChatId={chatId} />;
}
