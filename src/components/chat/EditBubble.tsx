import { useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { PressableScale } from '@/components/ui/PressableScale';
import type { Message } from '@/lib/db';
import { useTheme } from '@/theme/useTheme';

/** In-place editor for a user message: Cancel / Send. */
export function EditBubble({ msg, onCancel, onSave }: { msg: Message; onCancel: () => void; onSave: (text: string) => void }) {
  const { c, t } = useTheme();
  const [text, setText] = useState(msg.content);
  const can = text.trim().length > 0 && text.trim() !== msg.content.trim();
  return (
    <Animated.View entering={FadeIn.duration(160)} style={{ backgroundColor: c.bubble, borderRadius: 20, padding: 12, gap: 10, marginVertical: 6 }}>
      <TextInput
        value={text}
        onChangeText={setText}
        autoFocus
        multiline
        selectionColor={c.accent + '66'}
        cursorColor={c.accent}
        accessibilityLabel="Edit message"
        style={[t.body, { color: c.text, maxHeight: 220, padding: 0, textAlignVertical: 'top' }]}
      />
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
        <PressableScale
          haptic="tick"
          onPress={onCancel}
          accessibilityRole="button"
          style={{ height: 36, paddingHorizontal: 16, borderRadius: 18, justifyContent: 'center', backgroundColor: c.surface2 }}
        >
          <Text style={[t.small, { color: c.text, fontFamily: 'Inter_600SemiBold' }]}>Cancel</Text>
        </PressableScale>
        <PressableScale
          haptic="light"
          disabled={!can}
          onPress={() => onSave(text)}
          accessibilityRole="button"
          style={{ height: 36, paddingHorizontal: 16, borderRadius: 18, justifyContent: 'center', backgroundColor: c.text, opacity: can ? 1 : 0.4 }}
        >
          <Text style={[t.small, { color: c.bg, fontFamily: 'Inter_600SemiBold' }]}>{msg.meta?.contextOnly ? 'Save' : 'Send'}</Text>
        </PressableScale>
      </View>
    </Animated.View>
  );
}
