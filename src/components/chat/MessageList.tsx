import { ArrowDown } from 'lucide-react-native';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { FlatList, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { FadeInDown, runOnJS, useAnimatedStyle, useSharedValue, withDelay, withSpring, withTiming, ZoomIn, ZoomOut } from 'react-native-reanimated';

import { IconButton } from '@/components/ui/IconButton';
import type { Message } from '@/lib/db';
import { hx } from '@/lib/haptics';
import type { Live } from '@/store/chat';
import { spring } from '@/theme/motion';
import { useTheme } from '@/theme/useTheme';

import { AssistantMessage } from './AssistantMessage';
import { UserMessage } from './UserMessage';

export interface MessageListHandle {
  /** Call right after sending: anchors the new turn at the top of the viewport (ChatGPT-style).
   *  `fromIndex` anchors an existing user message instead (edit & resend). */
  anchorLatest(fromIndex?: number): void;
  /** Bring a message into view (e.g. the one being edited, above the keyboard). */
  reveal(id: string): void;
}

type Props = {
  messages: Message[];
  /** list is mounting because the first message was just sent: anchor it instead of following */
  anchorOnMount?: boolean;
  live?: Live;
  onScrolled?: (y: number) => void;
  highlightId?: string;
  renderUserExtras?: (m: Message) => React.ReactNode;
  /** replaces the user bubble (inline editing) */
  renderUserOverride?: (m: Message) => React.ReactNode | undefined;
  renderAssistantFooter?: (m: Message, isLast: boolean) => React.ReactNode;
  onLongPress?: (m: Message) => void;
  onRetry?: (m: Message) => void;
};

const BOTTOM_SLOP = 48;

/**
 * Scrolling rules:
 * - Opening a chat lands at the bottom.
 * - After sending, the new user message is anchored near the top and the reply grows into the space
 *   below it (a footer spacer reserves that space). We don't chase the reply; a ↓ pill appears instead.
 * - If the user is at the bottom (or taps ↓), we follow new content until they drag away.
 */
export const MessageList = forwardRef<MessageListHandle, Props>(function MessageList(
  { messages, anchorOnMount, live, onScrolled, highlightId, renderUserExtras, renderUserOverride, renderAssistantFooter, onLongPress, onRetry },
  ref,
) {
  const { c } = useTheme();
  const list = useRef<FlatList<Message>>(null);
  const [atBottom, setAtBottom] = useState(true);
  const follow = useRef(!anchorOnMount);
  const dragging = useRef(false);
  const geo = useRef({ y: 0, contentH: 0, viewH: 0 });
  const [heights, setHeights] = useState<Record<string, number>>({});
  const [viewH, setViewH] = useState(0);
  const initial = useRef(true);
  // index from which the next user message becomes the anchor (set on send; 0 when mounting from the first send)
  const [anchorFrom, setAnchorFrom] = useState<number | null>(anchorOnMount ? 0 : null);
  const anchorIndex = anchorFrom == null ? -1 : messages.findIndex((m, i) => i >= anchorFrom && m.role === 'user');
  const anchorId = anchorIndex >= 0 ? messages[anchorIndex].id : null;
  // reserve space below the anchored turn so it can sit at the top while the reply grows into it
  let spacer = 0;
  if (anchorIndex >= 0) {
    let turn = 0;
    for (const m of messages.slice(anchorIndex)) turn += heights[m.id] ?? 0;
    spacer = Math.max(0, viewH - turn - 24);
  }

  const glided = useRef<string | null>(null);
  useImperativeHandle(ref, () => ({
    anchorLatest(fromIndex) {
      follow.current = false;
      glided.current = null;
      setAnchorFrom(fromIndex ?? messages.length);
    },
    reveal(id) {
      const index = messages.findIndex((m) => m.id === id);
      if (index >= 0) list.current?.scrollToIndex({ index, viewPosition: 0.2, animated: true });
    },
  }));

  // once the new turn has been measured, glide it to the top (once per send)
  const anchorMeasured = anchorId != null && heights[anchorId] != null;
  useEffect(() => {
    if (!anchorId || !anchorMeasured || glided.current === anchorId) return;
    glided.current = anchorId;
    requestAnimationFrame(() => list.current?.scrollToEnd({ animated: true }));
  }, [anchorId, anchorMeasured]);

  const onItemLayout = (id: string, index: number) => (e: LayoutChangeEvent) => {
    if (anchorFrom == null || index < anchorFrom) return; // only the anchored turn needs measuring
    const h = e.nativeEvent.layout.height;
    setHeights((hs) => (hs[id] === h ? hs : { ...hs, [id]: h }));
  };

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    geo.current = { y: contentOffset.y, contentH: contentSize.height, viewH: layoutMeasurement.height };
    const bottom = contentSize.height - (contentOffset.y + layoutMeasurement.height) < BOTTOM_SLOP;
    if (bottom !== atBottom) setAtBottom(bottom);
    if (dragging.current) follow.current = bottom;
    onScrolled?.(contentOffset.y);
  };

  const onContentSizeChange = (_: number, h: number) => {
    geo.current.contentH = h;
    // content can grow below the fold without any scroll event: keep the ↓ pill honest
    const bottom = h - (geo.current.y + geo.current.viewH) < BOTTOM_SLOP || follow.current;
    if (bottom !== atBottom) setAtBottom(bottom);
    if (initial.current && messages.length) {
      initial.current = false;
      if (highlightId || anchorOnMount) return;
      // the list ignores scrollToEnd until its first layout pass has committed: jump on the next frame
      requestAnimationFrame(() => list.current?.scrollToEnd({ animated: false }));
      return;
    }
    if (follow.current) list.current?.scrollToEnd({ animated: false });
  };

  useEffect(() => {
    if (!highlightId) return;
    const i = messages.findIndex((m) => m.id === highlightId);
    if (i >= 0) setTimeout(() => list.current?.scrollToIndex({ index: i, viewPosition: 0.25, animated: false }), 60);
  }, [highlightId]); // eslint-disable-line react-hooks/exhaustive-deps

  const lastId = messages[messages.length - 1]?.id;
  const renderItem = ({ item, index }: { item: Message; index: number }) => (
    <Animated.View onLayout={onItemLayout(item.id, index)} entering={item.id === anchorId ? FadeInDown.springify().damping(20).stiffness(260) : undefined}>
      <HighlightPulse on={item.id === highlightId}>
        {item.role === 'user' ? (
          (renderUserOverride?.(item) ?? (
            <Pressy onLongPress={() => onLongPress?.(item)} disabled={!onLongPress}>
              <UserMessage msg={item} above={renderUserExtras?.(item)} />
            </Pressy>
          ))
        ) : (
          <Pressy onLongPress={() => onLongPress?.(item)} disabled={!onLongPress || item.status === 'streaming'}>
            <AssistantMessage msg={item} live={live?.messageId === item.id ? live : undefined} isLast={item.id === lastId} onRetry={onRetry ? () => onRetry(item) : undefined} footer={renderAssistantFooter?.(item, item.id === lastId)} />
          </Pressy>
        )}
      </HighlightPulse>
    </Animated.View>
  );

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        ref={list}
        data={messages}
        keyExtractor={(m) => m.id}
        renderItem={renderItem}
        extraData={live}
        onScroll={onScroll}
        scrollEventThrottle={16}
        onScrollBeginDrag={() => {
          dragging.current = true;
        }}
        onScrollEndDrag={() => {
          dragging.current = false;
        }}
        onContentSizeChange={onContentSizeChange}
        onLayout={(e) => {
          geo.current.viewH = e.nativeEvent.layout.height;
          setViewH(e.nativeEvent.layout.height);
        }}
        onScrollToIndexFailed={(info) => list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false })}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12 }}
        ListFooterComponent={<View style={{ height: spacer }} />}
        windowSize={11}
        maxToRenderPerBatch={8}
      />
      {!atBottom && spacer === 0 && messages.length > 0 && (
        <Animated.View entering={ZoomIn.duration(160)} exiting={ZoomOut.duration(120)} style={{ position: 'absolute', bottom: 12, alignSelf: 'center' }}>
          <IconButton
            icon={ArrowDown}
            label="Scroll to bottom"
            size={18}
            diameter={36}
            haptic="tick"
            bg={c.surface2}
            style={{ borderWidth: 1, borderColor: c.border, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 8, elevation: 4 }}
            onPress={() => {
              follow.current = true;
              list.current?.scrollToEnd({ animated: true });
            }}
          />
        </Animated.View>
      )}
    </View>
  );
});

/**
 * Long-press with a gentle press-in scale. A gesture-handler long-press (not a Pressable) so it also
 * fires over the native markdown view, and it fails as soon as the finger moves so scrolling wins.
 */
function Pressy({ children, onLongPress, disabled }: { children: React.ReactNode; onLongPress: () => void; disabled?: boolean }) {
  const scale = useSharedValue(1);
  const fire = () => {
    hx.light();
    onLongPress();
  };
  const g = Gesture.LongPress()
    .enabled(!disabled)
    .minDuration(380)
    .maxDistance(10)
    .onBegin(() => {
      scale.set(withDelay(120, withTiming(0.985, { duration: 260 })));
    })
    .onStart(() => {
      scale.set(withSpring(1, spring));
      runOnJS(fire)();
    })
    .onFinalize(() => {
      scale.set(withSpring(1, spring));
    });
  const st = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <GestureDetector gesture={g}>
      <Animated.View style={st}>{children}</Animated.View>
    </GestureDetector>
  );
}

function HighlightPulse({ on, children }: { on: boolean; children: React.ReactNode }) {
  const { c } = useTheme();
  const [lit, setLit] = useState(on);
  useEffect(() => {
    if (!on) return;
    const h = setTimeout(() => setLit(false), 1400);
    return () => clearTimeout(h);
  }, [on]);
  return (
    <View style={{ borderRadius: 12, backgroundColor: lit ? c.accent + '1F' : 'transparent', marginHorizontal: -8, paddingHorizontal: 8 }}>{children}</View>
  );
}
