import { useEffect, useState } from 'react';
import { View } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';

import { useTheme } from '@/theme/useTheme';

const BARS = 36;

/** Scrolling level meter: newest sample on the right. */
export function Waveform({ level, active }: { level: SharedValue<number>; active: boolean }) {
  const { c } = useTheme();
  const [samples, setSamples] = useState<number[]>(() => Array(BARS).fill(0));
  useEffect(() => {
    if (!active) return;
    const h = setInterval(() => {
      const v = level.value; // read outside the updater: React runs updaters during render
      setSamples((s) => [...s.slice(1), v]);
    }, 70);
    return () => clearInterval(h);
  }, [active, level]);
  return (
    <View style={{ flex: 1, height: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 2 }} accessibilityLabel="Listening">
      {samples.map((v, i) => (
        <View
          key={i}
          style={{
            flex: 1,
            maxWidth: 3,
            height: Math.max(3, Math.min(1, v * 1.4) * 34),
            borderRadius: 2,
            backgroundColor: c.text,
            opacity: 0.35 + 0.65 * (i / BARS),
          }}
        />
      ))}
    </View>
  );
}
