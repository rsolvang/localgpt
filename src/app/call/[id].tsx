import { useLocalSearchParams } from 'expo-router';

import { CallScreen } from '@/components/call/CallScreen';
import { RealtimeCallScreen } from '@/components/call/RealtimeCallScreen';
import { realtimeCalls } from '@/lib/realtimeAudio';
import { useApp } from '@/store/app';

export default function CallRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const realtime = useApp((s) => realtimeCalls(s.settings));
  const chatId = id === 'new' ? null : id;
  return realtime ? <RealtimeCallScreen initialChatId={chatId} /> : <CallScreen initialChatId={chatId} />;
}
