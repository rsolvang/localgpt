import { ChevronRight } from 'lucide-react-native';
import { Children, type ReactNode, useState } from 'react';
import { Switch as RNSwitch, Text, TextInput, type TextInputProps, View } from 'react-native';
import Animated, { FadeIn, LinearTransition, useAnimatedStyle, withSpring } from 'react-native-reanimated';

import { hx } from '@/lib/haptics';
import { snappy } from '@/theme/motion';
import { useTheme } from '@/theme/useTheme';

import { PressableScale } from './PressableScale';

export function Section({ title, footer, children }: { title?: string; footer?: ReactNode; children: ReactNode }) {
  const { c, t } = useTheme();
  const items = Children.toArray(children).filter(Boolean);
  return (
    <View style={{ marginTop: 28 }}>
      {title && <Text style={[t.caption, { color: c.textMuted, marginLeft: 16, marginBottom: 8 }]}>{title}</Text>}
      <View style={{ backgroundColor: c.surface, borderRadius: 16, overflow: 'hidden' }}>
        {items.map((child, i) => (
          <View key={i}>
            {i > 0 && <View style={{ height: 1, backgroundColor: c.border, marginLeft: 16 }} />}
            {child}
          </View>
        ))}
      </View>
      {footer && (
        <View style={{ marginTop: 8, marginHorizontal: 16 }}>
          {typeof footer === 'string' ? <Text style={[t.caption, { color: c.textFaint, fontFamily: 'Inter_400Regular' }]}>{footer}</Text> : footer}
        </View>
      )}
    </View>
  );
}

/** Collapsible Section: header shows a one-line summary when closed; children render only while open. */
export function Group({
  title,
  summary,
  footer,
  defaultOpen = false,
  children,
}: {
  title: string;
  summary?: string;
  footer?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const { c, t } = useTheme();
  const [open, setOpen] = useState(defaultOpen);
  const turn = useAnimatedStyle(() => ({ transform: [{ rotate: withSpring(open ? '90deg' : '0deg', snappy) }] }), [open]);
  return (
    <Animated.View layout={LinearTransition.springify().damping(snappy.damping).stiffness(snappy.stiffness)} style={{ marginTop: 12 }}>
      <View style={{ backgroundColor: c.surface, borderRadius: 16, overflow: 'hidden' }}>
        <PressableScale
          to={0.99}
          haptic="tick"
          onPress={() => setOpen((o) => !o)}
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityState={{ expanded: open }}
          style={{ flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingHorizontal: 16, gap: 12 }}
        >
          <Text style={[t.bodyMedium, { color: c.text }]}>{title}</Text>
          <Text style={[t.small, { color: c.textMuted, flex: 1, textAlign: 'right' }]} numberOfLines={1}>
            {open ? '' : summary}
          </Text>
          <Animated.View style={turn}>
            <ChevronRight size={18} color={c.textFaint} />
          </Animated.View>
        </PressableScale>
        {open &&
          Children.toArray(children)
            .filter(Boolean)
            .map((child, i) => (
              <Animated.View key={i} entering={FadeIn.duration(160)}>
                <View style={{ height: 1, backgroundColor: c.border, marginLeft: 16 }} />
                {child}
              </Animated.View>
            ))}
      </View>
      {open && footer && (
        <View style={{ marginTop: 8, marginHorizontal: 16 }}>
          {typeof footer === 'string' ? <Text style={[t.caption, { color: c.textFaint, fontFamily: 'Inter_400Regular' }]}>{footer}</Text> : footer}
        </View>
      )}
    </Animated.View>
  );
}

export function Row({
  label,
  detail,
  onPress,
  right,
  chevron = !!onPress,
}: {
  label: string;
  detail?: string;
  onPress?: () => void;
  right?: ReactNode;
  chevron?: boolean;
}) {
  const { c, t } = useTheme();
  const body = (
    <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingHorizontal: 16, gap: 12 }}>
      <Text style={[t.body, { color: c.text, flexShrink: 0 }]}>{label}</Text>
      <Text style={[t.body, { color: c.textMuted, flex: 1, textAlign: 'right' }]} numberOfLines={1} ellipsizeMode="middle">
        {detail}
      </Text>
      {right}
      {chevron && <ChevronRight size={18} color={c.textFaint} />}
    </View>
  );
  return onPress ? (
    <PressableScale to={0.99} onPress={onPress} accessibilityRole="button" accessibilityHint={detail}>
      {body}
    </PressableScale>
  ) : (
    body
  );
}

export function Field({ label, right, ...input }: TextInputProps & { label: string; right?: ReactNode }) {
  const { c, t } = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 6 }}>
      <Text style={[t.caption, { color: c.textMuted }]}>{label}</Text>
      <View style={{ flexDirection: 'row', alignItems: input.multiline ? 'flex-start' : 'center', gap: 8 }}>
        <TextInput
          placeholderTextColor={c.textFaint}
          selectionColor={c.accent}
          cursorColor={c.accent}
          autoCapitalize="none"
          autoCorrect={false}
          {...input}
          onFocus={(e) => {
            setFocused(true);
            input.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            input.onBlur?.(e);
          }}
          style={[
            t.body,
            {
              flex: 1,
              color: c.text,
              backgroundColor: c.surface2,
              borderRadius: 10,
              paddingHorizontal: 12,
              paddingVertical: 10,
              borderWidth: 1,
              borderColor: focused ? c.accent : 'transparent',
              textAlignVertical: input.multiline ? 'top' : 'center',
            },
            input.style,
          ]}
        />
        {right}
      </View>
    </View>
  );
}

export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  const { c, t } = useTheme();
  const [w, setW] = useState(0);
  const idx = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const seg = w / options.length;
  const pill = useAnimatedStyle(() => ({ transform: [{ translateX: withSpring(idx * seg, { damping: 30, stiffness: 300, reduceMotion: snappy.reduceMotion }) }], width: seg }), [idx, seg]);
  return (
    <View
      accessibilityRole="radiogroup"
      onLayout={(e) => setW(e.nativeEvent.layout.width - 4)}
      style={{ flexDirection: 'row', backgroundColor: c.surface2, borderRadius: 10, padding: 2, margin: 12, marginTop: 4 }}
    >
      {w > 0 && <Animated.View style={[{ position: 'absolute', top: 2, bottom: 2, left: 2, borderRadius: 8, backgroundColor: c.bg }, pill]} />}
      {options.map((o) => {
        const on = o.value === value;
        return (
          <PressableScale
            key={String(o.value)}
            to={0.96}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            onPress={() => {
              if (!on) {
                hx.tick();
                onChange(o.value);
              }
            }}
            style={{ flex: 1, alignItems: 'center', justifyContent: 'center', height: 34 }}
          >
            <Text style={[t.small, { color: on ? c.text : c.textMuted, fontFamily: on ? 'Inter_600SemiBold' : 'Inter_500Medium' }]}>{o.label}</Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

export function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  const { c } = useTheme();
  return (
    <Row
      label={label}
      chevron={false}
      right={
        <RNSwitch
          accessibilityLabel={label}
          value={value}
          onValueChange={(v) => {
            hx.tick();
            onChange(v);
          }}
          trackColor={{ false: c.surface2, true: c.accent }}
          thumbColor="#FFFFFF"
        />
      }
    />
  );
}

/** Small inline status for "Test" actions. */
export function Status({ state, text }: { state: 'idle' | 'busy' | 'ok' | 'fail'; text?: string }) {
  const { c, t } = useTheme();
  if (state === 'idle') return null;
  const color = state === 'ok' ? c.success : state === 'fail' ? c.danger : c.textMuted;
  return (
    <Text style={[t.caption, { color, fontFamily: 'Inter_400Regular', paddingHorizontal: 16, paddingBottom: 12 }]} accessibilityLiveRegion="polite">
      {state === 'busy' ? 'Testing…' : text}
    </Text>
  );
}
