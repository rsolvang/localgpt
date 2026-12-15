import { router } from 'expo-router';
import { AudioLines, Mic, MicOff, PhoneOff } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { FadeIn, FadeOut, runOnJS, type SharedValue, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MessageList } from '@/components/chat/MessageList';
import { VoiceSheet } from '@/components/settings/VoiceSheet';
import { IconButton } from '@/components/ui/IconButton';
import { PressableScale } from '@/components/ui/PressableScale';
import { SheetBackGuard } from '@/components/ui/Sheet';
import type { CallState } from '@/lib/callMachine';
import { callNotification } from '@/lib/callNotification';
import { hx } from '@/lib/haptics';
import { useApp } from '@/store/app';
import { loadMessages, useChat } from '@/store/chat';
import { spring } from '@/theme/motion';
import { useTheme } from '@/theme/useTheme';

import type { PrivateCall } from './PrivateCall';
import { CallOrb } from './CallOrb';

const NONE: never[] = [];
const DRAG = 280; // px of pull that fully reveals the transcript

export const CALL_LABEL: Record<CallState, string> = {
  connecting: 'Connecting',
  listening: 'Listening',
  transcribing: 'Thinking',
  thinking: 'Thinking',
  speaking: 'Speaking',
  muted: 'Muted',
  error: 'Something went wrong',
};

/** The call's screen, whichever engine runs it: orb, status, controls, and the transcript pulled down from the orb. */
export function CallView({
  state,
  level,
  sub,
  muted,
  chatId,
  voicePicker,
  privateCall,
  onTapOrb,
  onToggleMute,
}: {
  state: CallState;
  level: SharedValue<number>;
  sub: string;
  muted: boolean;
  chatId: string | null;
  /** offer the Kokoro voice picker */
  voicePicker?: boolean;
  privateCall?: PrivateCall;
  onTapOrb: () => void;
  onToggleMute: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { c } = useTheme();
  const [voiceOpen, setVoiceOpen] = useState(false);
  // Transcript: pull the orb down to read the conversation while the call keeps running underneath.
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(false); // mount the list on first reveal, then keep it
  const publicMessages = useChat((s) => (chatId ? s.byChat[chatId] : undefined)) ?? NONE;
  const publicStreaming = useChat((s) => (chatId ? s.live[chatId] : undefined));
  const messages = privateCall?.messages ?? publicMessages;
  const streaming = privateCall ? privateCall.live : publicStreaming;
  const end = privateCall?.end ?? (() => router.back());
  const reveal = useSharedValue(0); // 0 orb, 1 transcript
  const settle = (to: boolean) => {
    if (to && chatId && !privateCall) loadMessages(chatId);
    if (to) setSeen(true);
    if (to !== open) hx.light();
    setOpen(to);
  };
  const toggle = (to: boolean) => {
    reveal.set(withSpring(to ? 1 : 0, spring));
    settle(to);
  };
  const pull = (from: 0 | 1) =>
    Gesture.Pan()
      .activeOffsetY([-12, 12])
      .failOffsetX([-24, 24])
      .onStart(() => {
        if (from === 0) runOnJS(setSeen)(true);
      })
      .onUpdate((e) => {
        reveal.set(Math.min(1, Math.max(0, from + e.translationY / DRAG)));
      })
      .onEnd((e) => {
        const to = e.velocityY > 600 ? 1 : e.velocityY < -600 ? 0 : reveal.value > 0.5 ? 1 : 0;
        reveal.set(withSpring(to, spring));
        runOnJS(settle)(to === 1);
      });
  const orbLayer = useAnimatedStyle(() => ({
    opacity: 1 - reveal.value,
    transform: [{ translateY: reveal.value * DRAG * 0.5 }, { scale: 1 - reveal.value * 0.3 }],
  }));
  const transcriptLayer = useAnimatedStyle(() => ({
    opacity: reveal.value,
    transform: [{ translateY: (reveal.value - 1) * 32 }],
  }));

  return (
    <SheetBackGuard.Provider value>
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        {seen && (
          <Animated.View
            pointerEvents={open ? 'auto' : 'none'}
            style={[StyleSheet.absoluteFill, { backgroundColor: c.bg, paddingTop: insets.top, paddingBottom: insets.bottom + 8 }, transcriptLayer]}
          >
            <MessageList messages={messages} live={streaming} />
            <GestureDetector gesture={pull(1)}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 8 }}>
                <Pressable
                  onPress={() => toggle(false)}
                  accessibilityRole="button"
                  accessibilityLabel={`${CALL_LABEL[state]}. Back to call`}
                  style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 }}
                >
                  <CallOrb state={state} level={level} size={44} />
                  <Text style={{ color: c.textMuted, fontFamily: 'Inter_500Medium', fontSize: 15 }}>{CALL_LABEL[state]}</Text>
                </Pressable>
                <IconButton
                  icon={muted ? MicOff : Mic}
                  label={muted ? 'Unmute' : 'Mute'}
                  haptic="tick"
                  diameter={44}
                  bg={muted ? c.text : c.surface2}
                  color={muted ? c.bg : c.text}
                  onPress={onToggleMute}
                />
                <IconButton icon={PhoneOff} label="End call" haptic="tick" diameter={44} bg="#E5484D" color="#fff" onPress={end} />
              </View>
            </GestureDetector>
          </Animated.View>
        )}
        <Animated.View pointerEvents={open ? 'none' : 'auto'} style={[{ flex: 1, paddingTop: insets.top, paddingBottom: insets.bottom + 24 }, orbLayer]}>
          <GestureDetector gesture={pull(0)}>
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 28 }}>
              <Pressable
                onPress={onTapOrb}
                accessibilityRole="button"
                accessibilityLabel={`${CALL_LABEL[state]}. ${sub}`}
                accessibilityActions={[{ name: 'transcript', label: 'Show transcript' }]}
                onAccessibilityAction={() => toggle(true)}
              >
                <CallOrb state={state} level={level} />
              </Pressable>
              <View style={{ alignItems: 'center', gap: 8, minHeight: 84, paddingHorizontal: 32 }}>
                <Animated.Text
                  key={CALL_LABEL[state]}
                  entering={FadeIn.duration(220)}
                  exiting={FadeOut.duration(120)}
                  accessibilityLiveRegion="polite"
                  style={{ color: '#fff', fontFamily: 'Inter_600SemiBold', fontSize: 20 }}
                >
                  {CALL_LABEL[state]}
                </Animated.Text>
                <Text
                  style={{ color: 'rgba(255,255,255,0.6)', fontFamily: 'Inter_400Regular', fontSize: 15, lineHeight: 22, textAlign: 'center' }}
                  numberOfLines={3}
                  ellipsizeMode="head"
                >
                  {sub}
                </Text>
              </View>
            </View>
          </GestureDetector>
          <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 28 }}>
            <Control label={muted ? 'Unmute' : 'Mute'} onPress={onToggleMute} on={muted}>
              {muted ? <MicOff size={26} color="#000" /> : <Mic size={26} color="#fff" />}
            </Control>
            {voicePicker && (
              <Control label="Choose voice" onPress={() => setVoiceOpen(true)}>
                <AudioLines size={26} color="#fff" />
              </Control>
            )}
            <Control label="End call" onPress={end} danger>
              <PhoneOff size={26} color="#fff" />
            </Control>
          </View>
        </Animated.View>
        {voicePicker && <VoiceSheet open={voiceOpen} onClose={() => setVoiceOpen(false)} />}
      </View>
    </SheetBackGuard.Provider>
  );
}

/** Android's ongoing call notification while `on`: tapping it returns to the call, its End call hangs up. */
export function useCallNotification(on: boolean, chatId: string | null, who: string, onEnd?: () => void) {
  const chat = useApp((s) => (chatId ? s.chats.find((x) => x.id === chatId) : undefined));
  const title = chat && chat.title !== 'New chat' ? chat.title : null;
  useEffect(() => {
    if (on) callNotification?.start(`Call with ${who}`, title ? `${title} · Tap to return` : 'Tap to return');
  }, [on, who, title]);
  useEffect(() => {
    const sub = callNotification?.addListener('onEndCall', () => onEnd ? onEnd() : router.back());
    return () => sub?.remove();
  }, [onEnd]);
}

function Control({ children, label, onPress, on, danger }: { children: React.ReactNode; label: string; onPress: () => void; on?: boolean; danger?: boolean }) {
  return (
    <PressableScale
      haptic="tick"
      to={0.9}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{
        width: 64,
        height: 64,
        borderRadius: 32,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: danger ? '#E5484D' : on ? '#fff' : 'rgba(255,255,255,0.14)',
      }}
    >
      {children}
    </PressableScale>
  );
}
