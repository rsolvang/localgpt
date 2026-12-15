import { Image } from 'expo-image';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { ImageViewer, type Rect as ViewRect } from '@/components/attachments/ImageViewer';
import type { ImageJob } from '@/lib/agent';
import { SIZES } from '@/lib/comfy';
import type { Attachment } from '@/lib/db';
import { useTheme } from '@/theme/useTheme';

const RADIUS = 18;

/** Display size for an image: as wide as the reply column (capped), never taller than ~58% of the screen. */
function useFrame(w: number, h: number) {
  const win = useWindowDimensions();
  let width = Math.min(win.width - 32, 420);
  let height = (width * h) / w;
  const maxH = win.height * 0.58;
  if (height > maxH) {
    height = maxH;
    width = (height * w) / h;
  }
  return { width, height };
}

const STAGE_LABEL: Record<ImageJob['stage'], string> = {
  queued: 'Waiting for the GPU',
  loading: 'Loading model',
  creating: 'Creating image',
  finishing: 'Finishing',
};

const progressOf = (j: ImageJob) =>
  j.stage === 'finishing' ? 0.97 : j.stage === 'creating' && j.steps ? 0.06 + 0.88 * (j.step / j.steps) : j.stage === 'loading' ? 0.04 : 0.015;

/**
 * Images the assistant made, plus the one it is making. Each image lives in a slot keyed by position, so when
 * the file lands it takes over the slot that showed its live previews: the preview layer stays put underneath
 * and the full-resolution image dissolves in on top, with no layout jump and no empty frame in between.
 */
export function GeneratedImages({ images, job }: { images: Attachment[]; job?: ImageJob }) {
  const [viewer, setViewer] = useState<{ i: number; rect: ViewRect | null } | null>(null);
  const refs = useRef<(View | null)[]>([]);
  if (!images.length && !job) return null;

  const open = (i: number) => {
    const v = refs.current[i];
    if (!v) return setViewer({ i, rect: null });
    v.measureInWindow((x, y, width, height) => setViewer({ i, rect: { x, y, width, height } }));
  };

  return (
    <View style={{ gap: 14, marginBottom: 10 }}>
      {/* one array, so the in-progress slot and the finished image share a key (and the same mounted Slot) */}
      {[...images, ...(job ? [job] : [])].map((x, i) =>
        'uri' in x ? (
          <Slot key={`slot-${i}`} a={x} onOpen={() => open(i)} setRef={(r) => (refs.current[i] = r)} />
        ) : (
          <Slot key={`slot-${i}`} job={x} />
        ),
      )}
      {viewer && <ImageViewer images={images} start={viewer.i} origin={viewer.rect} onClose={() => setViewer(null)} />}
    </View>
  );
}

function Slot({ a, job, onOpen, setRef }: { a?: Attachment; job?: ImageJob; onOpen?: () => void; setRef?: (r: View | null) => void }) {
  const { c, t } = useTheme();
  const [w, h] = a ? [a.width ?? 1, a.height ?? 1] : (job!.size ?? SIZES[job!.aspect]);
  const size = useFrame(w, h);
  const [expanded, setExpanded] = useState(false);
  // the latest live preview; it outlives the job so the finished image can dissolve in over it
  const [preview, setPreview] = useState<string>();
  if (job?.preview && job.preview !== preview) setPreview(job.preview);
  const prompt = a?.meta?.prompt ?? job?.prompt;
  const frac = !job ? 1 : job.stage === 'creating' && job.steps ? job.step / job.steps : job.stage === 'finishing' ? 1 : 0;

  return (
    <View style={{ width: size.width, gap: 8 }}>
      <View ref={setRef} collapsable={false} style={{ ...size, borderRadius: RADIUS, overflow: 'hidden', backgroundColor: c.surface2 }}>
        {preview ? (
          <Image
            source={{ uri: preview }}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            // pulls focus as the steps go by: soft at first, sharp by the last step
            blurRadius={Math.round(14 * (1 - frac) ** 1.5)}
            // hard cuts between frames: a cross-dissolve dips through the background and reads as flicker
            transition={null}
            cachePolicy="none"
          />
        ) : (
          job && <Sheen />
        )}
        {a && (
          <Pressable
            onPress={onOpen}
            accessibilityRole="imagebutton"
            accessibilityLabel={prompt ? `Image: ${prompt}. Opens full screen` : 'Generated image. Opens full screen'}
            style={StyleSheet.absoluteFill}
          >
            <Image source={{ uri: a.uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={{ duration: 420, effect: 'cross-dissolve' }} />
          </Pressable>
        )}
        {job && <Status job={job} onImage={!!preview} />}
      </View>
      {!!prompt && (
        <Pressable onPress={() => setExpanded((v) => !v)} accessibilityRole="button" accessibilityLabel={`Prompt: ${prompt}`} accessibilityHint={expanded ? 'Collapses the prompt' : 'Shows the full prompt'}>
          <Text numberOfLines={expanded ? undefined : 2} style={[t.small, { color: c.textFaint, paddingHorizontal: 2 }]}>
            {prompt}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

/** Stage label and progress line over the frame while the image is being made. */
function Status({ job, onImage }: { job: ImageJob; onImage: boolean }) {
  const { c } = useTheme();
  const progress = useSharedValue(progressOf(job));
  useEffect(() => {
    progress.set(withTiming(progressOf(job), { duration: 380, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System }));
  }, [job, progress]);
  const bar = useAnimatedStyle(() => ({ width: `${progress.value * 100}%` }));

  return (
    <View
      style={StyleSheet.absoluteFill}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={`${STAGE_LABEL[job.stage]}: ${job.prompt}`}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(progressOf(job) * 100) }}
    >
      <Animated.View
        entering={FadeIn.duration(200)}
        style={{ position: 'absolute', top: 12, left: 12, flexDirection: 'row', alignItems: 'center', gap: 7, height: 28, paddingHorizontal: 11, borderRadius: 14, backgroundColor: 'rgba(0,0,0,0.45)' }}
      >
        <Beacon />
        <Text style={{ color: '#fff', fontFamily: 'Inter_500Medium', fontSize: 12.5 }} accessibilityLiveRegion="polite">
          {STAGE_LABEL[job.stage]}
        </Text>
      </Animated.View>
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, backgroundColor: onImage ? 'rgba(0,0,0,0.25)' : c.text + '12' }}>
        <Animated.View style={[{ height: 3, backgroundColor: c.accent }, bar]} />
      </View>
    </View>
  );
}

/** A soft band of light drifting across the empty frame. */
function Sheen() {
  const { c } = useTheme();
  const { width } = useWindowDimensions();
  const x = useSharedValue(-1);
  useEffect(() => {
    x.set(withRepeat(withTiming(1, { duration: 1700, easing: Easing.inOut(Easing.quad), reduceMotion: ReduceMotion.System }), -1, false));
  }, [x]);
  const st = useAnimatedStyle(() => ({ transform: [{ translateX: x.value * width }, { rotate: '14deg' }] }));
  return (
    <Animated.View pointerEvents="none" style={[{ position: 'absolute', top: '-25%', bottom: '-25%', left: '-30%', width: '90%' }, st]}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="sheen" x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor={c.text} stopOpacity="0" />
            <Stop offset="0.5" stopColor={c.text} stopOpacity="0.07" />
            <Stop offset="1" stopColor={c.text} stopOpacity="0" />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#sheen)" />
      </Svg>
    </Animated.View>
  );
}

function Beacon() {
  const { c } = useTheme();
  const o = useSharedValue(1);
  useEffect(() => {
    o.set(withRepeat(withSequence(withTiming(0.3, { duration: 650 }), withTiming(1, { duration: 650 })), -1, false, undefined, ReduceMotion.System));
  }, [o]);
  const st = useAnimatedStyle(() => ({ opacity: o.value }));
  return <Animated.View style={[{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.accent }, st]} />;
}
