import * as WebBrowser from 'expo-web-browser';
import { memo, type ReactNode, useMemo } from 'react';
import { Text, View } from 'react-native';

import type { Message } from '@/lib/db';
import { regenerate, type Live } from '@/store/chat';
import { useTheme } from '@/theme/useTheme';

import { ArtifactMarkdown } from './Artifact';
import { ErrorCard, SourceChips, ThinkingBlock, TypingDot } from './Bits';
import { BrowserCards } from './BrowserLiveView';
import { CodeRuns } from './CodeRun';
import { GeneratedImages } from './GeneratedImages';
import { ToolActivity } from './ToolActivity';
import { useReveal } from './useReveal';

export const AssistantMessage = memo(function AssistantMessage({ msg, live, footer, isLast, onRetry }: { msg: Message; live?: Live; footer?: ReactNode; isLast: boolean; onRetry?: () => void }) {
  const { c, t } = useTheme();
  const streaming = msg.status === 'streaming';
  const shown = useReveal(msg.content, streaming);
  const revealing = streaming || shown < msg.content.length;
  const phase = streaming ? live?.phase : undefined;
  const sources = msg.sources ?? [];
  const all = msg.attachments ?? [];
  const images = all.filter((a) => !a.meta?.browse && !a.meta?.code);
  const shots = all.filter((a) => a.meta?.browse);
  const made = all.filter((a) => a.meta?.code);
  const runs = (msg.rounds ?? []).flatMap((r) => r.calls.flatMap((c) => (c.code ? [c.code] : [])));
  const calls = useMemo(() => [...(msg.rounds ?? []).flatMap((r) => r.calls), ...((streaming && live?.calls) || [])], [msg.rounds, streaming, live?.calls]);
  const job = streaming ? live?.image : undefined;
  const browseJob = streaming ? live?.browse : undefined;
  const codeJob = streaming ? live?.code : undefined;
  const media = all.length > 0 || runs.length > 0 || !!job || !!browseJob || !!codeJob;
  // images and code runs sit where they happened in the reply: after what the model said first, before its closing line
  const ats = [...all.map((a) => a.meta?.at), ...runs.map((r) => r.at)].filter((n): n is number => n !== undefined);
  const at = ats.length ? Math.min(...ats) : job || browseJob || codeJob ? (codeJob?.at ?? msg.content.length) : 0;
  const text = revealing ? msg.content.slice(0, shown) : msg.content;
  const [before, after] = [text.slice(0, at).trimEnd(), text.slice(at).trimStart()];
  const md = (t: string, live: boolean) => (
    <ArtifactMarkdown
      text={t}
      streaming={live}
      citeCount={sources.length}
      onCite={(n) => sources[n - 1] && WebBrowser.openBrowserAsync(sources[n - 1].url)}
    />
  );

  return (
    <View style={{ paddingVertical: 6 }}>
      {!!msg.reasoning && <ThinkingBlock reasoning={msg.reasoning} thinking={phase === 'thinking'} thinkMs={msg.meta?.thinkMs} />}
      <ToolActivity calls={calls} live={streaming} />
      {sources.length > 0 && <SourceChips sources={sources} />}
      {streaming && !msg.content && phase !== 'searching' && phase !== 'imaging' && phase !== 'browsing' && phase !== 'coding' && phase !== 'thinking' && <TypingDot />}
      {!!before && <View style={{ marginBottom: media ? 10 : 0 }}>{md(before, revealing && !media)}</View>}
      <CodeRuns runs={runs} live={codeJob} attachments={made} />
      <GeneratedImages images={images} job={job} />
      <BrowserCards shots={shots} job={browseJob} />
      {!!after && md(after, revealing)}
      {msg.status === 'error' && <ErrorCard error={msg.error} kind={msg.meta?.errorKind} onRetry={isLast ? onRetry ?? (() => regenerate(msg.chatId, msg.id)) : undefined} />}
      {msg.status === 'stopped' && <Text style={[t.caption, { color: c.textFaint, fontFamily: 'Inter_400Regular', marginTop: 2 }]}>Stopped</Text>}
      {!revealing && footer}
    </View>
  );
});
