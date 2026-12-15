import type { ReactNode } from 'react';
import { Pressable, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';

import { hx } from '@/lib/haptics';
import { snappy } from '@/theme/motion';

const APressable = Animated.createAnimatedComponent(Pressable);

type Props = Omit<PressableProps, 'style' | 'children'> & {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** scale while pressed */
  to?: number;
  haptic?: 'tick' | 'light';
};

/** Pressable with a spring scale-down on press — the base touch feedback across the app. */
export function PressableScale({ children, style, to = 0.97, haptic, onPressIn, onPressOut, onPress, onLongPress, ...rest }: Props) {
  const s = useSharedValue(1);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: s.value }] }));
  return (
    <APressable
      {...rest}
      onPressIn={(e) => {
        s.set(withSpring(to, snappy));
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        s.set(withSpring(1, snappy));
        onPressOut?.(e);
      }}
      onPress={
        onPress &&
        ((e) => {
          if (haptic) hx[haptic]();
          onPress(e);
        })
      }
      onLongPress={onLongPress}
      style={[style, anim]}
    >
      {children}
    </APressable>
  );
}
