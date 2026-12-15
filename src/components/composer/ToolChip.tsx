import type { LucideIcon } from 'lucide-react-native';
import { Text } from 'react-native';
import Animated, { useAnimatedStyle, withSpring } from 'react-native-reanimated';

import { PressableScale } from '@/components/ui/PressableScale';
import { snappy } from '@/theme/motion';
import { useTheme } from '@/theme/useTheme';

/** A composer toggle that makes the next message use a tool (web search, image creation). */
export function ToolChip({ icon: Icon, label, a11yLabel, on, disabled, onToggle }: { icon: LucideIcon; label: string; a11yLabel: string; on: boolean; disabled?: boolean; onToggle: () => void }) {
  const { c, t } = useTheme();
  const pop = useAnimatedStyle(() => ({ transform: [{ scale: withSpring(1, snappy) }] }), [on]);
  return (
    <PressableScale
      to={0.92}
      haptic="tick"
      onPress={onToggle}
      accessibilityRole="switch"
      accessibilityState={{ checked: on, disabled }}
      disabled={disabled}
      accessibilityLabel={a11yLabel}
      hitSlop={6}
    >
      <Animated.View
        style={[
          { flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 12, borderRadius: 17, borderWidth: 1 },
          { borderColor: on ? c.accent : c.border, backgroundColor: on ? c.accent + '26' : 'transparent', opacity: disabled ? 0.4 : 1 },
          pop,
        ]}
      >
        <Icon size={15} color={on ? c.accent : c.textMuted} strokeWidth={2} />
        <Text style={[t.small, { fontFamily: 'Inter_500Medium', color: on ? c.accent : c.textMuted }]}>{label}</Text>
      </Animated.View>
    </PressableScale>
  );
}
