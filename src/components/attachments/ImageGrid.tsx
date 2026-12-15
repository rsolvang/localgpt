import { Image } from 'expo-image';
import { useRef, useState } from 'react';
import { Pressable, Text, useWindowDimensions, View } from 'react-native';

import type { Attachment } from '@/lib/db';
import { useTheme } from '@/theme/useTheme';

import { ImageViewer, type Rect } from './ImageViewer';

const GAP = 4;

/** Right-aligned photo grid above a user bubble: 1 → large, 2 → pair, 3+ → 2×2 with a "+N" tile. */
export function ImageGrid({ images }: { images: Attachment[] }) {
  const { c } = useTheme();
  const { width } = useWindowDimensions();
  const [viewer, setViewer] = useState<{ i: number; rect: Rect | null } | null>(null);
  const refs = useRef<(View | null)[]>([]);
  if (!images.length) return null;

  const single = images.length === 1;
  const W = Math.min(240, width * 0.7);
  const one = images[0];
  const singleH = Math.max(120, Math.min(320, W * ((one.height ?? 1) / (one.width ?? 1))));
  const cell = (W - GAP) / 2;
  const shown = single ? images : images.slice(0, 4);
  const extra = images.length - 4;

  const open = (i: number) => {
    const v = refs.current[i];
    if (!v) return setViewer({ i, rect: null });
    v.measureInWindow((x, y, w, h) => setViewer({ i, rect: { x, y, width: w, height: h } }));
  };

  return (
    <View style={{ width: W, flexDirection: 'row', flexWrap: 'wrap', gap: GAP, borderRadius: 18, overflow: 'hidden' }}>
      {shown.map((a, i) => (
        <Pressable key={a.id} onPress={() => open(i)} accessibilityRole="imagebutton" accessibilityLabel={`Open image ${i + 1} of ${images.length}`}>
          <View
            ref={(r) => {
              refs.current[i] = r;
            }}
            collapsable={false}
          >
            <Image
              source={{ uri: a.uri }}
              style={{ width: single ? W : cell, height: single ? singleH : images.length === 2 ? cell * 1.25 : cell, backgroundColor: c.surface2 }}
              contentFit="cover"
              transition={150}
            />
            {i === 3 && extra > 0 && (
              <View style={{ position: 'absolute', inset: 0, backgroundColor: c.scrim, alignItems: 'center', justifyContent: 'center' }}>
                <Text style={{ color: '#fff', fontFamily: 'Inter_600SemiBold', fontSize: 22 }}>+{extra}</Text>
              </View>
            )}
          </View>
        </Pressable>
      ))}
      {viewer && <ImageViewer images={images} start={viewer.i} origin={viewer.rect} onClose={() => setViewer(null)} />}
    </View>
  );
}
