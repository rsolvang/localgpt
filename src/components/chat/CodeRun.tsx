import * as Clipboard from 'expo-clipboard';
import { ChevronRight, CircleAlert, Copy, SquareTerminal } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import Animated, { FadeIn, LinearTransition, useAnimatedStyle, withSpring } from 'react-native-reanimated';

import { DocCard } from '@/components/attachments/DocCard';
import { PressableScale } from '@/components/ui/PressableScale';
import { type CodeRun, isFinished } from '@/lib/code';
import type { Attachment } from '@/lib/db';
import { hx } from '@/lib/haptics';
import { toast } from '@/store/ui';
import { snappy, spring } from '@/theme/motion';
import { useTheme } from '@/theme/useTheme';

import { Pulsing } from './Bits';
import { GeneratedImages } from './GeneratedImages';

const LANG = { python: 'Python', bash: 'Shell' } as const;
/** Output beyond this is cut from the top: the end is where results and errors are. */
const SHOW_CHARS = 6000;
const CODE_LINES = 16;

const secs = (ms: number) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`);

/** The last `max` characters of the output, keeping each part's kind. */
function tail(out: CodeRun['output'], max: number) {
  let skip = Math.max(0, out.reduce((n, o) => n + o.text.length, 0) - max);
  const kept: CodeRun['output'] = [];
  for (const o of out) {
    if (skip >= o.text.length) {
      skip -= o.text.length;
      continue;
    }
    kept.push({ ...o, text: o.text.slice(skip) });
    skip = 0;
  }
  return kept;
}

function useElapsed(running: boolean) {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  return now - start;
}

/** The code runs of a reply, each with the charts and files it made. */
export function CodeRuns({ runs, live, attachments }: { runs: CodeRun[]; live?: CodeRun; attachments: Attachment[] }) {
  if (!runs.length && !live) return null;
  const byId = new Map(attachments.map((a) => [a.id, a]));
  return (
    <View style={{ gap: 12, marginBottom: 10 }}>
      {[...runs, ...(live ? [live] : [])].map((r, i) => (
        <RunBlock key={i} run={r} byId={byId} live={r === live} />
      ))}
    </View>
  );
}

function RunBlock({ run, byId, live }: { run: CodeRun; byId: Map<string, Attachment>; live: boolean }) {
  const charts = (run.charts ?? []).flatMap((id) => byId.get(id) ?? []);
  const files = run.files.flatMap((f) => (f.attachmentId ? (byId.get(f.attachmentId) ?? []) : []));
  return (
    <View style={{ gap: 10 }}>
      <RunCard run={run} live={live} />
      {charts.length > 0 && <GeneratedImages images={charts} />}
      {files.length > 0 && (
        <View style={{ gap: 8 }}>
          {files.map((a) => (
            <DocCard key={a.id} a={a} />
          ))}
        </View>
      )}
    </View>
  );
}

function RunCard({ run, live }: { run: CodeRun; live: boolean }) {
  const { c, t } = useTheme();
  const running = !isFinished(run.status);
  const [open, setOpen] = useState<boolean | null>(null);
  const expanded = open ?? running; // open while it runs, then folds away unless the user opened it
  const [fullCode, setFullCode] = useState(false);
  const elapsed = useElapsed(running && live);
  const chevron = useAnimatedStyle(() => ({ transform: [{ rotate: withSpring(expanded ? '90deg' : '0deg', snappy) }] }), [expanded]);
  const failed = run.status === 'error' || run.status === 'timeout';
  const lang = LANG[run.language] ?? 'code';
  const label = running
    ? run.status === 'starting'
      ? run.uploaded.length
        ? 'Copying your files'
        : 'Starting'
      : run.status === 'queued'
        ? 'Waiting for the sandbox'
        : `Running ${lang}${elapsed >= 2000 ? ` · ${Math.round(elapsed / 1000)}s` : ''}`
    : run.status === 'done'
      ? `Ran ${lang}${run.ms !== undefined ? ` · ${secs(run.ms)}` : ''}`
      : run.status === 'error'
        ? `${lang} error`
        : run.status === 'timeout'
          ? 'Timed out'
          : 'Stopped';
  const out = run.output;
  const total = out.reduce((n, o) => n + o.text.length, 0);
  const lines = run.code.split('\n');
  const longCode = lines.length > CODE_LINES;

  const shown = tail(out, SHOW_CHARS);

  return (
    <Animated.View
      layout={LinearTransition.springify().damping(spring.damping).stiffness(spring.stiffness)}
      style={{ backgroundColor: c.surface, borderRadius: 14, overflow: 'hidden' }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${label}. ${expanded ? 'Hide' : 'Show'} the code and output`}
        onPress={() => {
          hx.tick();
          setOpen(!expanded);
        }}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 12 }}
      >
        {failed ? <CircleAlert size={16} color={c.danger} /> : <SquareTerminal size={16} color={c.textMuted} />}
        {running ? (
          <Pulsing style={[t.small, { color: c.textMuted, fontFamily: 'Inter_500Medium', flex: 1 }]}>{label}</Pulsing>
        ) : (
          <Text style={[t.small, { color: failed ? c.danger : c.textMuted, fontFamily: 'Inter_500Medium', flex: 1 }]}>{label}</Text>
        )}
        <Animated.View style={chevron}>
          <ChevronRight size={15} color={c.textMuted} />
        </Animated.View>
      </Pressable>
      {expanded && (
        <Animated.View entering={FadeIn.duration(160)} style={{ borderTopWidth: 1, borderTopColor: c.border }}>
          <View style={{ backgroundColor: c.surface2 }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ padding: 12, paddingRight: 44 }}>
              <Text selectable style={[t.mono, { color: c.text, fontSize: 12.5, lineHeight: 18 }]}>
                {fullCode || !longCode ? run.code : lines.slice(0, CODE_LINES).join('\n')}
              </Text>
            </ScrollView>
            <PressableScale
              haptic="tick"
              accessibilityRole="button"
              accessibilityLabel="Copy code"
              onPress={async () => {
                await Clipboard.setStringAsync(run.code);
                toast('Code copied');
              }}
              style={{ position: 'absolute', top: 6, right: 6, width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' }}
            >
              <Copy size={14} color={c.textMuted} />
            </PressableScale>
            {longCode && (
              <Pressable onPress={() => setFullCode((v) => !v)} accessibilityRole="button" style={{ paddingHorizontal: 12, paddingBottom: 10 }}>
                <Text style={[t.caption, { color: c.accent }]}>{fullCode ? 'Show less' : `Show all ${lines.length} lines`}</Text>
              </Pressable>
            )}
          </View>
          {(shown.length > 0 || !running) && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ padding: 12 }}>
              <Text selectable style={[t.mono, { fontSize: 12.5, lineHeight: 18, color: c.textMuted }]}>
                {total > SHOW_CHARS && <Text style={{ color: c.textFaint }}>{'…\n'}</Text>}
                {shown.length
                  ? shown.map((o, i) => (
                      <Text key={i} style={{ color: o.type === 'error' || o.type === 'stderr' ? c.danger : o.type === 'result' ? c.text : c.textMuted }}>
                        {i === shown.length - 1 ? o.text.replace(/\n+$/, '') : o.text}
                      </Text>
                    ))
                  : 'No output'}
              </Text>
            </ScrollView>
          )}
          {run.notes.length > 0 && <Text style={[t.caption, { color: c.textFaint, paddingHorizontal: 12, paddingBottom: 12 }]}>{run.notes.join(' ')}</Text>}
        </Animated.View>
      )}
    </Animated.View>
  );
}
