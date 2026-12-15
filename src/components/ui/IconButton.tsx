import type { LucideIcon } from 'lucide-react-native';
import type { StyleProp, ViewStyle } from 'react-native';

import { useTheme } from '@/theme/useTheme';

import { PressableScale } from './PressableScale';

type Props = {
  icon: LucideIcon;
  label: string;
  onPress?: () => void;
  onLongPress?: () => void;
  delayLongPress?: number;
  size?: number;
  /** visual diameter; hit target is always ≥ 44 */
  diameter?: number;
  color?: string;
  bg?: string;
  disabled?: boolean;
  haptic?: 'tick' | 'light';
  style?: StyleProp<ViewStyle>;
  strokeWidth?: number;
};

export function IconButton({
  icon: Icon,
  label,
  onPress,
  onLongPress,
  delayLongPress,
  size = 22,
  diameter = 40,
  color,
  bg,
  disabled,
  haptic,
  style,
  strokeWidth = 1.9,
}: Props) {
  const { c } = useTheme();
  const slop = Math.max(0, (44 - diameter) / 2);
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      hitSlop={slop}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={delayLongPress}
      haptic={haptic}
      to={0.9}
      style={[
        {
          width: diameter,
          height: diameter,
          borderRadius: diameter / 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: bg,
          opacity: disabled ? 0.35 : 1,
        },
        style,
      ]}
    >
      <Icon size={size} color={color ?? c.text} strokeWidth={strokeWidth} />
    </PressableScale>
  );
}
