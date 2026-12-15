import * as Clipboard from 'expo-clipboard';
import { Check, Copy, Download, ImageIcon, Pencil, RotateCcw, Share2, TextCursor, Trash, Volume2 } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Share, Text, View } from 'react-native';
import Animated, { FadeIn, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSequence, withTiming } from 'react-native-reanimated';

import { saveImage, shareImage } from '@/components/attachments/imageActions';
import { IconButton } from '@/components/ui/IconButton';
import { PressableScale } from '@/components/ui/PressableScale';
import { Sheet, SheetDivider, SheetItem } from '@/components/ui/Sheet';
import type { Message } from '@/lib/db';
import { hx } from '@/lib/haptics';
import { speakText, stopSpeaking, type TtsCfg, useTts } from '@/lib/tts';
import { settings } from '@/store/app';
import { deleteWithUndo, regenerate } from '@/store/chat';
import { toast } from '@/store/ui';
import { useTheme } from '@/theme/useTheme';

import { Markdown } from './Markdown';

export const ttsCfg = (): TtsCfg => ({ engine: settings().ttsEngine, baseUrl: settings().ttsUrl, voice: settings().voice, speed: settings().speed });

export function toggleSpeak(m: Message) {
  if (useTts.getState().playingKey === m.id) return stopSpeaking();
  speakText(m.content, m.id, ttsCfg, (e) => toast(/HTTP|fetch|Network/i.test(e.message) ? "Can't reach the voice server" : e.message, { kind: 'error' }));
}

/** Images the assistant generated in this message (they carry the prompt they were made from). */
const generated = (m: Message) => (m.attachments ?? []).filter((a) => a.kind === 'image' && a.meta?.prompt);

async function copy(text: string) {
  await Clipboard.setStringAsync(text);
  hx.success();
}

/** Three bars that bounce while a message is being read aloud. */
function SpeakingBars({ color }: { color: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2.5, height: 16 }}>
      {[0, 1, 2].map((i) => (
        <Bar key={i} delay={i * 120} color={color} />
      ))}
    </View>
  );
}
function Bar({ delay, color }: { delay: number; color: string }) {
  const h = useSharedValue(0.35);
  useEffect(() => {
    h.set(withDelay(delay, withRepeat(withSequence(withTiming(1, { duration: 280 }), withTiming(0.35, { duration: 280 })), -1)));
  }, [h, delay]);
  const st = useAnimatedStyle(() => ({ height: 16 * h.value }));
  return <Animated.View style={[{ width: 3, borderRadius: 2, backgroundColor: color }, st]} />;
}

/** Quiet row under a finished reply: save (generated images), copy, read aloud, regenerate (last reply only). */
export function ActionRow({ msg, isLast, onRegenerate }: { msg: Message; isLast: boolean; onRegenerate?: () => void }) {
  const { c } = useTheme();
  const [copied, setCopied] = useState(false);
  const playing = useTts((s) => s.playingKey === msg.id);
  const loading = useTts((s) => s.playingKey === msg.id && s.state === 'loading');
  if (msg.status !== 'done' && msg.status !== 'stopped') return null;
  const images = generated(msg);
  if (!msg.content && !images.length) return null;
  return (
    <Animated.View entering={FadeIn.duration(200)} style={{ flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: -8, marginTop: 2 }}>
      {images.length > 0 && (
        <IconButton
          icon={Download}
          label={images.length > 1 ? 'Save images to Photos' : 'Save to Photos'}
          size={17}
          diameter={36}
          color={c.textMuted}
          haptic="tick"
          onPress={async () => {
            for (const a of images) await saveImage(a);
          }}
        />
      )}
      {!!msg.content && <IconButton
        icon={copied ? Check : Copy}
        label={copied ? 'Copied' : 'Copy'}
        size={17}
        diameter={36}
        color={copied ? c.success : c.textMuted}
        onPress={async () => {
          await copy(msg.content);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      />}
      {!msg.content ? null : playing ? (
        <PressableScale
          onPress={stopSpeaking}
          accessibilityRole="button"
          accessibilityLabel="Stop reading"
          hitSlop={4}
          style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}
        >
          {loading ? <ActivityIndicator size="small" color={c.textMuted} /> : <SpeakingBars color={c.text} />}
        </PressableScale>
      ) : (
        <IconButton icon={Volume2} label="Read aloud" size={17} diameter={36} color={c.textMuted} haptic="tick" onPress={() => toggleSpeak(msg)} />
      )}
      {isLast && (
        <IconButton
          icon={RotateCcw}
          label="Regenerate"
          size={16}
          diameter={36}
          color={c.textMuted}
          haptic="tick"
          onPress={onRegenerate ?? (() => regenerate(msg.chatId, msg.id))}
        />
      )}
    </Animated.View>
  );
}

/** Long-press menu for any message. */
export function MessageSheet({
  msg,
  isLastAssistant,
  onClose,
  onEdit,
  onSelect,
  onRegenerate,
  onDelete,
}: {
  msg: Message | null;
  isLastAssistant: boolean;
  onClose: () => void;
  onEdit: (m: Message) => void;
  onSelect: (m: Message) => void;
  onRegenerate?: (m: Message) => void;
  onDelete?: (m: Message) => void;
}) {
  const act = (f: () => void) => () => {
    onClose();
    f();
  };
  const m = msg;
  return (
    <Sheet open={!!m} onClose={onClose}>
      {m && (
        <>
          {generated(m).length > 0 && (
            <>
              <SheetItem icon={Download} label="Save to Photos" onPress={act(async () => { for (const a of generated(m)) await saveImage(a); })} />
              <SheetItem icon={Share2} label="Share image" onPress={act(() => shareImage(generated(m)[0]))} />
              <SheetItem icon={ImageIcon} label="Copy prompt" onPress={act(() => copy(generated(m).map((a) => a.meta!.prompt).join('\n\n')).then(() => toast('Prompt copied')))} />
            </>
          )}
          {!!m.content && (
            <>
              <SheetItem icon={Copy} label="Copy" onPress={act(() => copy(m.content).then(() => toast('Copied')))} />
              <SheetItem icon={TextCursor} label="Select text" onPress={act(() => onSelect(m))} />
              {m.role === 'assistant' && <SheetItem icon={Volume2} label="Read aloud" onPress={act(() => toggleSpeak(m))} />}
              <SheetItem icon={Share2} label="Share" onPress={act(() => Share.share({ message: m.content }))} />
            </>
          )}
          {m.role === 'user' && <SheetItem icon={Pencil} label="Edit" onPress={act(() => onEdit(m))} />}
          {m.role === 'assistant' && isLastAssistant && <SheetItem icon={RotateCcw} label="Regenerate" onPress={act(() => onRegenerate ? onRegenerate(m) : regenerate(m.chatId, m.id))} />}
          <SheetDivider />
          <SheetItem icon={Trash} label="Delete" destructive onPress={act(() => onDelete ? onDelete(m) : deleteWithUndo(m.chatId, m.id))} />
        </>
      )}
    </Sheet>
  );
}

/** Full message in a sheet with native selection handles. */
export function SelectTextSheet({ msg, onClose }: { msg: Message | null; onClose: () => void }) {
  const { c, t } = useTheme();
  return (
    <Sheet open={!!msg} onClose={onClose} title="Select text" scroll>
      {msg && (
        <View style={{ paddingHorizontal: 20, paddingBottom: 12 }}>
          {msg.role === 'assistant' ? (
            <Markdown text={msg.content} streaming={false} selectable />
          ) : (
            <Text selectable selectionColor={c.accent + '55'} style={[t.body, { color: c.text }]}>
              {msg.content}
            </Text>
          )}
        </View>
      )}
    </Sheet>
  );
}
