import * as Clipboard from 'expo-clipboard';
import { Bookmark, Check, ChevronRight, CircleAlert, Copy, FileText, Globe, History, ImageIcon, type LucideIcon, MessageSquarePlus, AppWindow, SquareTerminal, Wrench } from 'lucide-react-native';
import { memo, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import Animated, { FadeIn, LinearTransition, useAnimatedStyle, withSpring } from 'react-native-reanimated';

import type { ToolCall } from '@/lib/db';
import { hx } from '@/lib/haptics';
import { prettyArgs, type ToolKind, toolLabel, toolSummary } from '@/lib/toolLabels';
import { snappy, spring } from '@/theme/motion';
import { useTheme } from '@/theme/useTheme';

import { Pulsing } from './Bits';

const ICON: Record<ToolKind, LucideIcon> = {
  search: Globe,
  fetch: FileText,
  image: ImageIcon,
  browse: AppWindow,
  code: SquareTerminal,
  memory: Bookmark,
  pastChats: History,
  newChat: MessageSquarePlus,
  other: Wrench,
};
/** Results longer than this are cut until the user asks for all of it. */
const SHOW_CHARS = 1200;
const layout = LinearTransition.springify().damping(spring.damping).stiffness(spring.stiffness);
const secs = (ms: number) => (ms < 1000 ? `${ms}ms` : ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`);

function Chevron({ open, size = 15 }: { open: boolean; size?: number }) {
  const { c } = useTheme();
  const st = useAnimatedStyle(() => ({ transform: [{ rotate: withSpring(open ? '90deg' : '0deg', snappy) }] }), [open]);
  return (
    <Animated.View style={st}>
      <ChevronRight size={size} color={c.textMuted} />
    </Animated.View>
  );
}

/**
 * Every tool call the model made in this reply, as a collapsible timeline.
 * Collapsed it's one line (live: what's running now). Each step opens to show the exact input and output.
 */
export const ToolActivity = memo(function ToolActivity({ calls, live }: { calls: ToolCall[]; live: boolean }) {
  const { c, t } = useTheme();
  const [open, setOpen] = useState(false);
  if (!calls.length) return null;
  const running = live ? calls.find((x) => x.result === undefined) : undefined;
  const failed = calls.filter((x) => x.error).length;
  const now = running && toolLabel(running, true);
  const label = now ? `${now.title}${now.detail ? ` ${now.kind === 'fetch' ? now.detail : `“${now.detail}”`}` : ''}` : toolSummary(calls);
  const total = calls.reduce((n, x) => n + (x.ms ?? 0), 0);

  return (
    <Animated.View layout={layout} style={{ marginBottom: 10 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${label}. ${open ? 'Hide' : 'Show'} tool calls`}
        accessibilityLiveRegion="polite"
        onPress={() => {
          hx.tick();
          setOpen((v) => !v);
        }}
        hitSlop={8}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 32, maxWidth: '100%' }}
      >
        <Wrench size={14} color={c.textMuted} />
        {now ? (
          <Pulsing style={[t.small, { color: c.textMuted, fontFamily: 'Inter_500Medium', flexShrink: 1 }]}>{label}</Pulsing>
        ) : (
          <Text numberOfLines={1} style={[t.small, { color: c.textMuted, fontFamily: 'Inter_500Medium', flexShrink: 1 }]}>
            {label}
            {failed > 0 && <Text style={{ color: c.danger }}>{` · ${failed} failed`}</Text>}
            {!live && total > 0 && <Text style={{ color: c.textFaint, fontFamily: 'Inter_400Regular' }}>{` · ${secs(total)}`}</Text>}
          </Text>
        )}
        <Chevron open={open} />
      </Pressable>
      {open && (
        <Animated.View entering={FadeIn.duration(180)} style={{ marginTop: 4 }}>
          {calls.map((call, i) => (
            <Step key={call.id + i} call={call} live={live} last={i === calls.length - 1} />
          ))}
        </Animated.View>
      )}
    </Animated.View>
  );
});

function Step({ call, live, last }: { call: ToolCall; live: boolean; last: boolean }) {
  const { c, t } = useTheme();
  const [open, setOpen] = useState(false);
  const running = live && call.result === undefined;
  const l = toolLabel(call, running);
  const Icon = ICON[l.kind];
  return (
    <Animated.View layout={layout} style={{ flexDirection: 'row', gap: 10 }}>
      {/* the rail: an icon per step, joined by a line */}
      <View style={{ alignItems: 'center', width: 24 }}>
        <View style={{ width: 24, height: 24, borderRadius: 12, backgroundColor: c.surface2, alignItems: 'center', justifyContent: 'center', marginTop: 4 }}>
          <Icon size={13} color={call.error ? c.danger : c.textMuted} />
        </View>
        {!last && <View style={{ flex: 1, width: 1.5, backgroundColor: c.border, marginVertical: 2 }} />}
      </View>
      <View style={{ flex: 1, paddingBottom: last ? 0 : 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={`${l.title}${l.detail ? ` ${l.detail}` : ''}${call.error ? ', failed' : ''}. ${open ? 'Hide' : 'Show'} details`}
          onPress={() => {
            hx.tick();
            setOpen((v) => !v);
          }}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32 }}
        >
          <Text numberOfLines={open ? undefined : 1} style={[t.small, { color: c.text, flex: 1 }]}>
            {l.title}
            {!!l.detail && <Text style={{ color: c.textMuted }}>{` ${l.detail}`}</Text>}
          </Text>
          {running ? (
            <ActivityIndicator size="small" color={c.textMuted} />
          ) : call.error ? (
            <CircleAlert size={14} color={c.danger} />
          ) : call.ms !== undefined ? (
            <Text style={[t.caption, { color: c.textFaint, fontFamily: 'Inter_400Regular' }]}>{secs(call.ms)}</Text>
          ) : null}
          <Chevron open={open} size={14} />
        </Pressable>
        {open && (
          <Animated.View entering={FadeIn.duration(160)} style={{ gap: 8, paddingTop: 2, paddingBottom: 4 }}>
            <Block label="Input" sub={call.name} text={prettyArgs(call.args) || '{}'} />
            {running ? null : <Block label={call.error ? 'Error' : 'Output'} text={call.result ?? ''} danger={call.error} />}
          </Animated.View>
        )}
      </View>
    </Animated.View>
  );
}

function Block({ label, sub, text, danger }: { label: string; sub?: string; text: string; danger?: boolean }) {
  const { c, t } = useTheme();
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const long = text.length > SHOW_CHARS;
  const shown = long && !all ? `${text.slice(0, SHOW_CHARS).trimEnd()}…` : text;
  return (
    <View style={{ backgroundColor: c.surface, borderRadius: 12, overflow: 'hidden' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 12, paddingRight: 4, height: 34, gap: 6 }}>
        <Text style={[t.caption, { color: danger ? c.danger : c.textMuted }]}>{label}</Text>
        {!!sub && <Text style={[t.caption, { color: c.textFaint, fontFamily: 'JetBrainsMono_400Regular', flex: 1 }]} numberOfLines={1}>{sub}</Text>}
        {!sub && <View style={{ flex: 1 }} />}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Copy ${label.toLowerCase()}`}
          hitSlop={6}
          onPress={async () => {
            await Clipboard.setStringAsync(text);
            hx.tick();
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}
        >
          {copied ? <Check size={14} color={c.textMuted} /> : <Copy size={14} color={c.textMuted} />}
        </Pressable>
      </View>
      <Text selectable style={[t.mono, { color: danger ? c.danger : c.text, fontSize: 12, lineHeight: 17, paddingHorizontal: 12, paddingBottom: long ? 4 : 12 }]}>
        {shown || '(empty)'}
      </Text>
      {long && (
        <Pressable accessibilityRole="button" onPress={() => setAll((v) => !v)} hitSlop={6} style={{ paddingHorizontal: 12, paddingBottom: 10, paddingTop: 4, alignSelf: 'flex-start' }}>
          <Text style={[t.caption, { color: c.accent }]}>{all ? 'Show less' : `Show all · ${text.length.toLocaleString()} chars`}</Text>
        </Pressable>
      )}
    </View>
  );
}
