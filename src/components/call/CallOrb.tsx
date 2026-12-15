import { Canvas, Fill, Shader, Skia } from '@shopify/react-native-skia';
import { useEffect } from 'react';
import { type SharedValue, useDerivedValue, useFrameCallback, useSharedValue, withTiming } from 'react-native-reanimated';

import type { CallState } from '@/lib/callMachine';

// listening, thinking, speaking, muted, error: [deep, mid] 0..1 rgb; the top of the sphere is always near-white
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const PALETTE = [
  ['#1456F0', '#3D8BFF'],
  ['#5B3FE0', '#8F7BFF'],
  ['#0E7BE0', '#38B6FF'],
  ['#4A4A50', '#8A8A90'],
  ['#D32F2F', '#FF6B6B'],
].map((p) => p.map(hex));
const stateIndex = (s: CallState) =>
  s === 'listening' ? 0 : s === 'thinking' || s === 'transcribing' || s === 'connecting' ? 1 : s === 'speaking' ? 2 : s === 'muted' ? 3 : 4;

const mix = (a: number[], b: number[], f: number) => {
  'worklet';
  return a.map((v, i) => v + (b[i] - v) * f);
};

// A solid sphere, white on top and saturated blue below, split by a slow flowing wave. Three stacked bands
// (light, mid, deep) ride the wave with different phases, which gives the soft layered look.
const SKSL = `
uniform float2 res;
uniform float t;
uniform float lvl;
uniform float dim;
uniform float3 deep;
uniform float3 mid;

float hash(float2 p) {
  p = fract(p * float2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(float2 p) {
  float2 i = floor(p);
  float2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + float2(1, 0)), f.x), mix(hash(i + float2(0, 1)), hash(i + float2(1, 1)), f.x), f.y);
}

// wave height at x: a few sines plus slow noise so it never visibly loops
float wave(float x, float ph, float amp) {
  float w = sin(x * 2.4 + t * 0.8 + ph) * 0.5 + sin(x * 4.1 - t * 1.1 + ph * 1.7) * 0.3 + sin(x * 6.8 + t * 0.6 + ph * 2.3) * 0.2;
  float n = noise(float2(x * 1.3 + t * 0.15 + ph, ph)) - 0.5;
  return w * amp + n * 0.7;
}

half4 main(float2 xy) {
  float2 p = (xy - res * 0.5) / (res.y * 0.5);
  float R = 0.82 + 0.05 * lvl;
  float d = length(p);
  float mask = 1.0 - smoothstep(R - 0.012, R + 0.012, d);
  float2 q = p / R;
  float amp = 0.12 + 0.3 * lvl;

  float light = smoothstep(-0.5, 0.55, q.y - wave(q.x, 0.0, amp));
  float mids = smoothstep(-0.1, 0.8, q.y - wave(q.x, 2.0, amp) + 0.1);
  float deeps = smoothstep(0.35, 1.1, q.y - wave(q.x, 4.0, amp * 0.8) + 0.05);

  float3 pale = mix(mid, float3(1.0), 0.6);
  float3 col = mix(float3(1.0), pale, light);
  col = mix(col, mid, mids);
  col = mix(col, deep, deeps);
  col *= 1.0 - 0.14 * smoothstep(0.75, 1.0, d / R) * light;

  float a = mask * dim;
  return half4(half3(col * a), half(a));
}
`;
const effect = Skia.RuntimeEffect.Make(SKSL);

/**
 * The Call mode orb: a fluid, ChatGPT-style sphere drawn by a shader.
 * Listening swells and ripples with your voice, speaking with the assistant's audio; thinking flows faster.
 */
export function CallOrb({ state, level, size = 260 }: { state: CallState; level: SharedValue<number>; size?: number }) {
  const phase = useSharedValue(0);
  const live = useSharedValue(0);
  const idx = useSharedValue(stateIndex(state));
  useFrameCallback((f) => {
    const i = idx.value;
    const speed = i > 0.5 && i < 1.5 ? 2.2 : i > 2.5 && i < 3.5 ? 0.35 : 1; // thinking churns, muted drifts
    phase.set(phase.value + ((f.timeSincePreviousFrame ?? 16) / 1000) * speed); // integrate so speed changes never jump
    live.set(live.value + (level.value - live.value) * 0.12); // ease toward the incoming level so the cloud never jitters
  });
  useEffect(() => {
    idx.set(withTiming(stateIndex(state), { duration: 600 }));
  }, [state, idx]);

  const uniforms = useDerivedValue(() => {
    const i = idx.value;
    const lo = Math.min(Math.floor(i), 3);
    const f = Math.min(1, i - lo);
    const react = i < 0.5 || (i > 1.5 && i < 2.5) ? live.value : 0;
    return {
      res: [size, size],
      t: phase.value,
      lvl: react,
      dim: i > 2.5 && i < 3.5 ? 0.55 : 1,
      deep: mix(PALETTE[lo][0], PALETTE[lo + 1][0], f),
      mid: mix(PALETTE[lo][1], PALETTE[lo + 1][1], f),
    };
  });

  if (!effect) return null;
  return (
    <Canvas style={{ width: size, height: size }}>
      <Fill>
        <Shader source={effect} uniforms={uniforms} />
      </Fill>
    </Canvas>
  );
}
