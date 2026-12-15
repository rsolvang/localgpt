import { Image } from 'expo-image';
import { X } from 'lucide-react-native';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition, ZoomIn } from 'react-native-reanimated';

import type { Draft } from '@/lib/attachments';
import { spring } from '@/theme/motion';
import { useTheme } from '@/theme/useTheme';

export const fmtSize = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${Math.round(b / 1024)} KB` : `${(b / 1048576).toFixed(1)} MB`);
export const extOf = (name: string) => (name.includes('.') ? name.split('.').pop()!.toUpperCase().slice(0, 4) : 'FILE');

export function DocBadge({ name, size = 36 }: { name: string; size?: number }) {
  const { c, t, dark } = useTheme();
  const ext = extOf(name);
  // muted tints per type, derived from the surface so they sit quietly in both themes
  const tint = ext === 'PDF' ? (dark ? '#4A2A2A' : '#F6E3E3') : ext.startsWith('DOC') ? (dark ? '#25324A' : '#E3EAF6') : c.surface2;
  const fg = ext === 'PDF' ? (dark ? '#FF9B9B' : '#B42318') : ext.startsWith('DOC') ? (dark ? '#9BB8FF' : '#1D4ED8') : c.textMuted;
  return (
    <View style={{ width: size, height: size, borderRadius: 10, backgroundColor: tint, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={[t.caption, { color: fg, fontSize: 10, fontFamily: 'Inter_600SemiBold' }]}>{ext}</Text>
    </View>
  );
}

const layout = LinearTransition.springify().damping(spring.damping).stiffness(spring.stiffness);

/** A shared or picked audio file on its way into the prompt via Whisper. */
export interface Clip {
  id: string;
  name: string;
  uri: string;
  size: number;
  status: 'processing' | 'error';
  error?: string;
}

function FileCard({ name, caption, busy, failed }: { name: string; caption: string; busy: boolean; failed: boolean }) {
  const { c, t } = useTheme();
  return (
    <View
      style={{
        width: 200,
        height: 64,
        borderRadius: 12,
        backgroundColor: c.surface2,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 10,
        borderWidth: failed ? 1 : 0,
        borderColor: c.danger,
      }}
    >
      <DocBadge name={name} />
      <View style={{ flex: 1 }}>
        <Text style={[t.small, { color: c.text, fontFamily: 'Inter_500Medium' }]} numberOfLines={1} ellipsizeMode="middle">
          {name}
        </Text>
        <Text style={[t.caption, { fontFamily: 'Inter_400Regular', color: failed ? c.danger : c.textMuted }]} numberOfLines={1}>
          {caption}
        </Text>
      </View>
      {busy && <ActivityIndicator size="small" color={c.textMuted} />}
    </View>
  );
}

type TrayProps = { drafts: Draft[]; clips?: Clip[]; onRemove: (id: string) => void; onRetry?: (c: Clip) => void };

export function AttachmentTray({ drafts, clips = [], onRemove, onRetry }: TrayProps) {
  const { c } = useTheme();
  if (!drafts.length && !clips.length) return null;
  const entries = [
    ...drafts.map((d) => ({
      id: d.id,
      name: d.name,
      image: d.kind === 'image' ? d.uri : undefined,
      busy: d.status === 'processing',
      failed: d.status === 'error',
      caption:
        d.status === 'processing'
          ? (d.progress ?? 'Reading…')
          : d.status === 'error'
            ? (d.error ?? "Can't read this file")
            : [
                d.meta?.scanned ? 'Scanned' : null,
                d.meta?.pages ? `${d.meta.pages} page${d.meta.pages === 1 ? '' : 's'}` : fmtSize(d.size),
                d.meta?.truncated ? 'partly included' : null,
              ]
                .filter(Boolean)
                .join(' · '),
      retry: undefined as (() => void) | undefined,
    })),
    ...clips.map((x) => ({
      id: x.id,
      name: x.name,
      image: undefined,
      busy: x.status === 'processing',
      failed: x.status === 'error',
      caption: x.status === 'processing' ? 'Transcribing…' : `${x.error ?? 'Transcription failed'} · Tap to retry`,
      retry: x.status === 'error' && onRetry ? () => onRetry(x) : undefined,
    })),
  ];
  return (
    <Animated.View entering={FadeIn.duration(160)} exiting={FadeOut.duration(120)}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: 8, paddingHorizontal: 8, paddingTop: 8, paddingBottom: 2 }}
      >
        {entries.map((e) => (
          <Animated.View
            key={e.id}
            entering={ZoomIn.springify().damping(spring.damping)}
            exiting={FadeOut.duration(140)}
            layout={layout}
            style={{ paddingTop: 6, paddingRight: 6 }}
          >
            {e.image ? (
              <Image
                source={{ uri: e.image }}
                style={{ width: 64, height: 64, borderRadius: 12, backgroundColor: c.surface2 }}
                contentFit="cover"
                transition={150}
                accessibilityLabel={e.name}
              />
            ) : e.retry ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`Retry transcribing ${e.name}`} onPress={e.retry}>
                <FileCard name={e.name} caption={e.caption} busy={e.busy} failed={e.failed} />
              </Pressable>
            ) : (
              <FileCard name={e.name} caption={e.caption} busy={e.busy} failed={e.failed} />
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove ${e.name}`}
              hitSlop={12}
              onPress={() => onRemove(e.id)}
              style={{
                position: 'absolute',
                top: 0,
                right: 0,
                width: 22,
                height: 22,
                borderRadius: 11,
                backgroundColor: c.text,
                alignItems: 'center',
                justifyContent: 'center',
                borderWidth: 2,
                borderColor: c.surface,
              }}
            >
              <X size={12} color={c.bg} strokeWidth={3} />
            </Pressable>
          </Animated.View>
        ))}
      </ScrollView>
    </Animated.View>
  );
}
