import { createContext, memo, useContext } from 'react';
import { Pressable, Text } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';

import { hx } from '@/lib/haptics';
import type { Chat } from '@/lib/db';
import { useTheme } from '@/theme/useTheme';

/** Provided by the drawer: a held row follows the finger (absolute Y); `end` reports whether it landed on a folder. */
export const ChatDrag = createContext<{
  start: (c: Chat, y: number) => void;
  move: (y: number) => void;
  end: (drop: boolean) => boolean;
} | null>(null);

export const ChatRow = memo(function ChatRow({
  chat,
  active,
  indent,
  onPress,
  onLongPress,
}: {
  chat: Chat;
  active: boolean;
  indent?: boolean;
  onPress: (c: Chat) => void;
  onLongPress: (c: Chat) => void;
}) {
  const { c, t } = useTheme();
  const drag = useContext(ChatDrag);
  // A gesture-handler pan, not Pressable.onLongPress: once it activates the root cancels the ScrollView and the Pressable,
  // so the finger owns the row. Moving before the delay fails it, so scrolling still wins.
  const hold = Gesture.Pan()
    .activateAfterLongPress(350)
    .runOnJS(true)
    .onStart((e) => {
      hx.light();
      drag?.start(chat, e.absoluteY);
    })
    .onUpdate((e) => drag?.move(e.absoluteY))
    .onEnd((e, ok) => {
      const dropped = drag?.end(ok) ?? false;
      if (ok && !dropped && Math.hypot(e.translationX, e.translationY) < 10) onLongPress(chat);
    });
  return (
    <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(140)} layout={LinearTransition.springify().damping(28).stiffness(240)}>
      <GestureDetector gesture={hold}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: active }}
          accessibilityActions={[{ name: 'longpress' }]}
          onAccessibilityAction={() => onLongPress(chat)}
          onPress={() => onPress(chat)}
          style={({ pressed }) => ({
            minHeight: 44,
            justifyContent: 'center',
            paddingHorizontal: 12,
            marginLeft: indent ? 22 : 0,
            borderRadius: 10,
            backgroundColor: active ? c.surface2 : pressed ? c.surface : 'transparent',
          })}
        >
          <Text style={[t.body, { color: c.text, fontSize: 15 }]} numberOfLines={1}>
            {chat.title}
          </Text>
        </Pressable>
      </GestureDetector>
    </Animated.View>
  );
});
