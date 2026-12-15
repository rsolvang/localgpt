import { ArrowUp, AudioLines, Mic } from 'lucide-react-native';
import { useEffect, useRef } from 'react';
import { View } from 'react-native';
import Animated, { interpolateColor, useAnimatedStyle, useSharedValue, withTiming, ZoomIn, ZoomOut } from 'react-native-reanimated';

import { PressableScale } from '@/components/ui/PressableScale';
import { hx } from '@/lib/haptics';
import { snappy } from '@/theme/motion';
import { useTheme } from '@/theme/useTheme';

export type ActionMode = 'mic' | 'send' | 'stop' | 'call';

const ICON_IN = ZoomIn.springify()
  .damping(snappy.damping)
  .stiffness(snappy.stiffness)
  .withInitialValues({ transform: [{ scale: 0.6 }] });

/** Composer's trailing button: morphs between mic, call, send and stop with a cross-scale and color blend. */
export function ActionButton({
  mode,
  disabled,
  onPress,
  onLongPress,
}: {
  mode: ActionMode;
  disabled?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
}) {
  const { c } = useTheme();
  const filled = mode === 'send' || mode === 'stop' || mode === 'call';
  const v = useSharedValue(filled ? 1 : 0);
  const first = useRef(true);
  useEffect(() => {
    v.set(withTiming(filled ? 1 : 0, { duration: 150 }));
    if (!first.current) hx.tick();
    first.current = false;
  }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const bg = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(v.value, [0, 1], ['transparent', c.text]) }));
  const fg = filled ? c.bg : c.text;
  const label = mode === 'send' ? 'Send' : mode === 'stop' ? 'Stop generating' : mode === 'call' ? 'Start voice call' : 'Dictate';
  return (
    <PressableScale to={0.88} onPress={onPress} onLongPress={onLongPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label} hitSlop={4}>
      <Animated.View style={[{ width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.35 : 1 }, bg]}>
        <Animated.View key={mode} entering={ICON_IN} exiting={ZoomOut.duration(90)}>
          {mode === 'send' && <ArrowUp size={20} color={fg} strokeWidth={2.6} />}
          {mode === 'stop' && <View style={{ width: 12, height: 12, borderRadius: 3, backgroundColor: fg }} />}
          {mode === 'mic' && <Mic size={21} color={fg} strokeWidth={2} />}
          {mode === 'call' && <AudioLines size={19} color={fg} strokeWidth={2.2} />}
        </Animated.View>
      </Animated.View>
    </PressableScale>
  );
}
