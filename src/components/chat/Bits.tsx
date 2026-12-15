import { Image } from 'expo-image';
import * as WebBrowser from 'expo-web-browser';
import { router } from 'expo-router';
import { ChevronRight, CircleAlert, Globe, RotateCcw, Settings } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import Animated, {
  FadeIn,
  FadeInRight,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import { PressableScale } from '@/components/ui/PressableScale';
import { faviconFor, hostOf } from '@/lib/citations';
import type { Source } from '@/lib/db';
import { hx } from '@/lib/haptics';
import { snappy, spring } from '@/theme/motion';
import { useTheme } from '@/theme/useTheme';

import { LinkedText } from './LinkedText';

/** Pulsing dot shown before the first token. */
export function TypingDot() {
  const { c } = useTheme();
  const s = useSharedValue(0.7);
  useEffect(() => {
    s.set(withRepeat(withSequence(withTiming(1, { duration: 600 }), withTiming(0.7, { duration: 600 })), -1));
  }, [s]);
  const st = useAnimatedStyle(() => ({ transform: [{ scale: s.value }], opacity: 0.5 + (s.value - 0.7) * 1.6 }));
  return (
    <Animated.View entering={FadeIn.duration(200)} style={{ height: 26, justifyContent: 'center' }} accessibilityLabel="Assistant is responding">
      <Animated.View style={[{ width: 12, height: 12, borderRadius: 6, backgroundColor: c.text }, st]} />
    </Animated.View>
  );
}

/** Text that breathes while work is in progress. */
export function Pulsing({ children, style }: { children: React.ReactNode; style: any }) {
  const o = useSharedValue(1);
  useEffect(() => {
    o.set(withRepeat(withSequence(withTiming(0.4, { duration: 800 }), withTiming(1, { duration: 800 })), -1));
  }, [o]);
  const st = useAnimatedStyle(() => ({ opacity: o.value }));
  return <Animated.Text style={[style, st]}>{children}</Animated.Text>;
}

export function ThinkingBlock({ reasoning, thinking, thinkMs }: { reasoning: string; thinking: boolean; thinkMs?: number }) {
  const { c, t } = useTheme();
  const [open, setOpen] = useState(false);
  const chevron = useAnimatedStyle(() => ({ transform: [{ rotate: withSpring(open ? '90deg' : '0deg', snappy) }] }), [open]);
  const secs = Math.max(1, Math.round((thinkMs ?? 0) / 1000));
  const tail = reasoning.trim().split('\n').filter(Boolean).pop() ?? '';
  return (
    <Animated.View layout={LinearTransition.springify().damping(spring.damping).stiffness(spring.stiffness)} style={{ marginBottom: 10 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => {
          hx.tick();
          setOpen((v) => !v);
        }}
        hitSlop={8}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', minHeight: 32 }}
      >
        {thinking ? (
          <Pulsing style={[t.small, { color: c.textMuted, fontFamily: 'Inter_500Medium' }]}>Thinking</Pulsing>
        ) : (
          <Text style={[t.small, { color: c.textMuted, fontFamily: 'Inter_500Medium' }]}>Thought for {secs}s</Text>
        )}
        <Animated.View style={chevron}>
          <ChevronRight size={15} color={c.textMuted} />
        </Animated.View>
      </Pressable>
      {thinking && !open && !!tail && (
        <Text style={[t.small, { color: c.textFaint }]} numberOfLines={1}>
          {tail}
        </Text>
      )}
      {open && (
        <Animated.View entering={FadeIn.duration(180)} style={{ borderLeftWidth: 2, borderLeftColor: c.border, paddingLeft: 12, marginTop: 4 }}>
          <LinkedText selectable style={[t.small, { color: c.textMuted, lineHeight: 21 }]}>
            {reasoning.trim()}
          </LinkedText>
        </Animated.View>
      )}
    </Animated.View>
  );
}

export function SearchStatus({ query }: { query?: string }) {
  const { c, t } = useTheme();
  return (
    <Animated.View
      entering={FadeIn.duration(180)}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28, marginBottom: 8 }}
      accessibilityLiveRegion="polite"
    >
      <Globe size={15} color={c.textMuted} />
      <Pulsing style={[t.small, { color: c.textMuted, flexShrink: 1 }]}>{/^https?:\/\//.test(query ?? '') ? `Reading ${hostOf(query!)}` : `Searching the web${query ? ` for “${query}”` : ''}`}</Pulsing>
    </Animated.View>
  );
}

export function SourceChips({ sources }: { sources: Source[] }) {
  const { c, t } = useTheme();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -16, marginBottom: 12 }}
      contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }}
    >
      {sources.map((s, i) => (
        <Animated.View
          key={s.url}
          entering={FadeInRight.delay(Math.min(i, 6) * 40)
            .springify()
            .damping(spring.damping)}
        >
          <PressableScale
            accessibilityRole="link"
            accessibilityLabel={`Source ${i + 1}: ${s.title}`}
            onPress={() => WebBrowser.openBrowserAsync(s.url)}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 7,
              height: 34,
              paddingLeft: 8,
              paddingRight: 12,
              borderRadius: 17,
              backgroundColor: c.surface,
              maxWidth: 220,
            }}
          >
            <Text style={[t.caption, { color: c.textFaint, minWidth: 10, textAlign: 'center' }]}>{i + 1}</Text>
            <Image source={{ uri: faviconFor(s.url) }} style={{ width: 16, height: 16, borderRadius: 4 }} transition={150} />
            <Text style={[t.small, { color: c.text, fontSize: 13 }]} numberOfLines={1}>
              {hostOf(s.url)}
            </Text>
          </PressableScale>
        </Animated.View>
      ))}
    </ScrollView>
  );
}

export function ErrorCard({ error, kind, onRetry }: { error?: string; kind?: string; onRetry?: () => void }) {
  const { c, t } = useTheme();
  const network = kind === 'network';
  const search = kind === 'search';
  const image = kind === 'image';
  return (
    <Animated.View
      entering={FadeIn.duration(200)}
      style={{ backgroundColor: c.surface, borderRadius: 14, padding: 14, gap: 10, marginTop: 4 }}
      accessibilityLiveRegion="polite"
    >
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <CircleAlert size={18} color={c.danger} style={{ marginTop: 2 }} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[t.bodyMedium, { color: c.text, fontSize: 15 }]}>
            {network ? "Can't reach your server" : search ? 'Web search unavailable' : image ? 'Can’t create images yet' : 'Something went wrong'}
          </Text>
          <Text style={[t.small, { color: c.textMuted }]}>{network ? 'Check your connection to the model server and try again.' : error}</Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
        {(search || image) && <CardButton icon={Settings} label="Open Settings" onPress={() => router.push('/settings')} />}
        {onRetry && <CardButton icon={RotateCcw} label="Retry" onPress={onRetry} primary />}
      </View>
    </Animated.View>
  );
}

function CardButton({ icon: Icon, label, onPress, primary }: { icon: typeof Settings; label: string; onPress: () => void; primary?: boolean }) {
  const { c, t } = useTheme();
  return (
    <PressableScale
      haptic="tick"
      onPress={onPress}
      accessibilityRole="button"
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        height: 36,
        paddingHorizontal: 14,
        borderRadius: 18,
        backgroundColor: primary ? c.text : c.surface2,
      }}
    >
      <Icon size={15} color={primary ? c.bg : c.text} />
      <Text style={[t.small, { fontFamily: 'Inter_600SemiBold', color: primary ? c.bg : c.text }]}>{label}</Text>
    </PressableScale>
  );
}
