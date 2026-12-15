import { Image } from 'expo-image';
import { Check, Download, Share2, X } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { FlatList, Modal, StatusBar, Text, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { Easing, interpolate, runOnJS, type SharedValue, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { IconButton } from '@/components/ui/IconButton';
import type { Attachment } from '@/lib/db';
import { hx } from '@/lib/haptics';

import { saveImage, shareImage } from './imageActions';

export type Rect = { x: number; y: number; width: number; height: number };

const SPRING = { damping: 22, stiffness: 240 };

function fitted(a: Attachment, W: number, H: number) {
  const ar = (a.width ?? 1) / (a.height ?? 1);
  return ar > W / H ? { w: W, h: W / ar } : { w: H * ar, h: H };
}

/**
 * Full-screen photo viewer: grows out of the tapped thumbnail, pages between a message's images,
 * pinch/double-tap to zoom, and a downward drag at 1× shrinks back into the thumbnail.
 */
export function ImageViewer({ images, start, origin, onClose }: { images: Attachment[]; start: number; origin: Rect | null; onClose: () => void }) {
  const { width: W, height: H } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [index, setIndex] = useState(start);
  const [zoomed, setZoomed] = useState(false);
  // toasts render under this modal, so Save confirms in place
  const [savedId, setSavedId] = useState<string | null>(null);
  const open = useSharedValue(0);
  const dragY = useSharedValue(0);

  useEffect(() => {
    open.set(withSpring(1, SPRING));
  }, [open]);

  const closing = useRef(false);
  const close = () => {
    if (closing.current) return;
    closing.current = true;
    hx.tick();
    const ms = index === start && origin ? 240 : 180;
    dragY.set(withTiming(0, { duration: ms }));
    open.set(withTiming(0, { duration: ms, easing: Easing.out(Easing.cubic) }));
    setTimeout(onClose, ms + 20); // unmount on the JS clock: animation callbacks can be dropped
  };

  const fit = fitted(images[start], W, H);
  const from = origin ? { s: origin.width / fit.w, x: origin.x + origin.width / 2 - W / 2, y: origin.y + origin.height / 2 - H / 2 } : { s: 0.9, x: 0, y: 0 };

  const backdrop = useAnimatedStyle(() => ({ opacity: open.value * interpolate(Math.abs(dragY.value), [0, 300], [1, 0.2], 'clamp') }));
  const chrome = useAnimatedStyle(() => ({ opacity: open.value * interpolate(Math.abs(dragY.value), [0, 80], [1, 0], 'clamp') }));
  const stage = useAnimatedStyle(() => {
    const k = index === start ? 1 - open.value : 0; // only the tapped image flies back into its thumbnail
    const s = 1 + (from.s - 1) * k;
    const drag = interpolate(Math.abs(dragY.value), [0, 400], [1, 0.75], 'clamp');
    return {
      opacity: index === start ? 1 : open.value,
      transform: [{ translateX: from.x * k }, { translateY: from.y * k + dragY.value }, { scale: s * drag }],
    };
  });

  return (
    <Modal transparent visible statusBarTranslucent navigationBarTranslucent animationType="none" onRequestClose={close}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <StatusBar barStyle="light-content" />
        <Animated.View style={[{ position: 'absolute', inset: 0, backgroundColor: '#000' }, backdrop]} />
        <Animated.View style={[{ flex: 1 }, stage]}>
          <FlatList
            data={images}
            horizontal
            pagingEnabled
            scrollEnabled={!zoomed && images.length > 1}
            initialScrollIndex={start}
            getItemLayout={(_, i) => ({ length: W, offset: W * i, index: i })}
            showsHorizontalScrollIndicator={false}
            keyExtractor={(a) => a.id}
            onMomentumScrollEnd={(e) => setIndex(Math.round(e.nativeEvent.contentOffset.x / W))}
            renderItem={({ item }) => <ZoomableImage a={item} W={W} H={H} dragY={dragY} onZoom={setZoomed} onDismiss={close} />}
          />
        </Animated.View>
        <Animated.View style={[{ position: 'absolute', top: insets.top + 4, left: 8, right: 8, flexDirection: 'row', alignItems: 'center' }, chrome]}>
          <IconButton icon={X} label="Close" color="#fff" bg="rgba(255,255,255,0.12)" onPress={close} />
          <View style={{ flex: 1, alignItems: 'center' }}>
            {images.length > 1 && <Text style={{ color: '#fff', fontFamily: 'Inter_500Medium', fontSize: 14 }}>{`${index + 1} / ${images.length}`}</Text>}
          </View>
          {!!images[index].meta?.prompt && (
            <IconButton
              icon={savedId === images[index].id ? Check : Download}
              label={savedId === images[index].id ? 'Saved to Photos' : 'Save to Photos'}
              color="#fff"
              bg="rgba(255,255,255,0.12)"
              onPress={async () => (await saveImage(images[index])) && setSavedId(images[index].id)}
              style={{ marginRight: 8 }}
            />
          )}
          <IconButton icon={Share2} label="Share image" color="#fff" bg="rgba(255,255,255,0.12)" onPress={() => shareImage(images[index])} />
        </Animated.View>
        {!!images[index].meta?.prompt && !zoomed && (
          <Animated.View
            pointerEvents="none"
            style={[{ position: 'absolute', left: 20, right: 20, bottom: insets.bottom + 20 }, chrome]}
          >
            <Text numberOfLines={4} style={{ color: 'rgba(255,255,255,0.82)', fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20, textAlign: 'center' }}>
              {images[index].meta!.prompt}
            </Text>
          </Animated.View>
        )}
      </GestureHandlerRootView>
    </Modal>
  );
}

function ZoomableImage({
  a,
  W,
  H,
  dragY,
  onZoom,
  onDismiss,
}: {
  a: Attachment;
  W: number;
  H: number;
  dragY: SharedValue<number>;
  onZoom: (z: boolean) => void;
  onDismiss: () => void;
}) {
  const fit = fitted(a, W, H);
  const [z, setZ] = useState(false);
  const zoomTo = (v: boolean) => {
    setZ(v);
    onZoom(v);
  };
  const scale = useSharedValue(1);
  const base = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const ox = useSharedValue(0);
  const oy = useSharedValue(0);

  const clampPan = (s: number) => {
    'worklet';
    const mx = Math.max(0, (fit.w * s - W) / 2);
    const my = Math.max(0, (fit.h * s - H) / 2);
    tx.set(withSpring(Math.min(mx, Math.max(-mx, tx.value)), SPRING));
    ty.set(withSpring(Math.min(my, Math.max(-my, ty.value)), SPRING));
  };

  const pinch = Gesture.Pinch()
    .onUpdate((e) => {
      scale.set(Math.min(5, Math.max(0.8, base.value * e.scale)));
    })
    .onEnd(() => {
      const s = Math.min(4, Math.max(1, scale.value));
      scale.set(withSpring(s, SPRING));
      base.set(s);
      if (s === 1) {
        tx.set(withSpring(0, SPRING));
        ty.set(withSpring(0, SPRING));
      } else clampPan(s);
      runOnJS(zoomTo)(s > 1);
    });

  const pan = Gesture.Pan()
    .averageTouches(true)
    .onStart(() => {
      ox.set(tx.value);
      oy.set(ty.value);
    })
    .onUpdate((e) => {
      if (base.value > 1) {
        tx.set(ox.value + e.translationX);
        ty.set(oy.value + e.translationY);
      } else if (Math.abs(e.translationY) > Math.abs(e.translationX)) {
        dragY.set(e.translationY);
      }
    })
    .onEnd((e) => {
      if (base.value > 1) return clampPan(base.value);
      if (Math.abs(dragY.value) > 120 || Math.abs(e.velocityY) > 900) runOnJS(onDismiss)();
      else dragY.set(withSpring(0, SPRING));
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .maxDistance(12) // any drag fails it at once, so pans don't wait on the double-tap timeout
    .onEnd((e) => {
      const to = base.value > 1 ? 1 : 2.5;
      base.set(to);
      scale.set(withSpring(to, SPRING));
      // zoom toward the tapped point
      tx.set(withSpring(to === 1 ? 0 : (W / 2 - e.x) * (to - 1), SPRING));
      ty.set(withSpring(to === 1 ? 0 : (H / 2 - e.y) * (to - 1), SPRING));
      if (to > 1) clampPan(to);
      runOnJS(zoomTo)(to > 1);
    });

  // horizontal paging stays with the list while at 1×: only claim the pan once it's vertical or zoomed
  const gesture = Gesture.Exclusive(doubleTap, Gesture.Simultaneous(pinch, pan.activeOffsetY([-12, 12]).failOffsetX([-12, 12])));
  const zoomedPan = Gesture.Exclusive(doubleTap, Gesture.Simultaneous(pinch, pan));

  const st = useAnimatedStyle(() => ({ transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: scale.value }] }));
  return (
    <GestureDetector gesture={z ? zoomedPan : gesture}>
      <View style={{ width: W, height: H, alignItems: 'center', justifyContent: 'center' }}>
        <Animated.View style={[{ width: fit.w, height: fit.h }, st]}>
          <Image source={{ uri: a.uri }} style={{ width: '100%', height: '100%' }} contentFit="contain" transition={0} accessibilityLabel={a.name} />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}
