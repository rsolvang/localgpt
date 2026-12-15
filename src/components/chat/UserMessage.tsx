import { Clock } from 'lucide-react-native';
import { memo, type ReactNode } from 'react';
import { Text, View } from 'react-native';

import type { Message } from '@/lib/db';
import { useTheme } from '@/theme/useTheme';

import { LinkedText } from './LinkedText';

export const UserMessage = memo(function UserMessage({ msg, above }: { msg: Message; above?: ReactNode }) {
  const { c, t } = useTheme();
  return (
    <View style={{ alignItems: 'flex-end', paddingVertical: 6, gap: 6 }}>
      {above}
      {!!msg.content && (
        <View style={{ maxWidth: '85%', backgroundColor: c.bubble, borderRadius: 20, borderBottomRightRadius: 6, paddingVertical: 10, paddingHorizontal: 15 }}>
          <LinkedText style={[t.body, { color: c.text }]}>{msg.content}</LinkedText>
        </View>
      )}
      {msg.status === 'queued' && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }} accessibilityLabel="Waiting for connection, sends automatically">
          <Clock size={12} color={c.textFaint} />
          <Text style={[t.caption, { color: c.textFaint }]}>Sends when you’re back online</Text>
        </View>
      )}
    </View>
  );
});
