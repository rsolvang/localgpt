import { useEffect } from 'react';
import { Pressable, Text } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { FadeInDown, FadeOutDown, runOnJS, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { dismissToast, useToast } from '@/store/ui';
import { spring } from '@/theme/motion';
import { tokens } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';

/** Single bottom toast. Auto-hides (2.5s, 5s with an action); swipe down to dismiss. */
export function Toast() {
  const msg = useToast((s) => s.current);
  const { t, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const y = useSharedValue(0);

  useEffect(() => {
    if (!msg) return;
    y.set(0);
    const h = setTimeout(dismissToast, msg.action ? 5000 : 2500);
    return () => clearTimeout(h);
  }, [msg, y]);

  const pan = Gesture.Pan()
    .onChange((e) => {
      y.set(Math.max(0, y.value + e.changeY));
    })
    .onEnd((e) => {
      if (y.value > 30 || e.velocityY > 500) runOnJS(dismissToast)();
      else y.set(withSpring(0, spring));
    });
  const drag = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));

  if (!msg) return null;
  // inverted surface so the toast reads as a transient layer above the chat
  const inv = dark ? tokens.light : tokens.dark;
  const bg = dark ? '#ECECEC' : '#1F1F1F';
  return (
    <GestureDetector gesture={pan}>
      <Animated.View
        key={msg.id}
        entering={FadeInDown.springify().damping(18).stiffness(220)}
        exiting={FadeOutDown.duration(160)}
        style={{ position: 'absolute', left: 16, right: 16, bottom: insets.bottom + 88 }}
      >
        <Animated.View
          accessibilityLiveRegion="polite"
          style={[
            {
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              paddingVertical: 12,
              paddingLeft: 16,
              paddingRight: msg.action ? 8 : 16,
              borderRadius: 14,
              backgroundColor: bg,
              shadowColor: '#000',
              shadowOpacity: 0.25,
              shadowRadius: 16,
              elevation: 8,
            },
            drag,
          ]}
        >
          <Text style={[t.small, { flex: 1, color: msg.kind === 'error' ? inv.danger : inv.text }]} numberOfLines={2}>
            {msg.message}
          </Text>
          {msg.action && (
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => {
                msg.action!.onPress();
                dismissToast();
              }}
              style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, opacity: pressed ? 0.6 : 1 })}
            >
              <Text style={[t.small, { fontFamily: 'Inter_600SemiBold', color: inv.accent }]}>{msg.action.label}</Text>
            </Pressable>
          )}
        </Animated.View>
      </Animated.View>
    </GestureDetector>
  );
}
