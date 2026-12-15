import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { memo, useContext, useMemo } from 'react';
import { Linking } from 'react-native';
import { EnrichedMarkdownText, type MarkdownStyle } from 'react-native-enriched-markdown';
import remend from 'remend';

import { linkCitations, linkifyMarkdown, normalizeHref, unescapeAutolinks } from '@/lib/citations';
import { hx } from '@/lib/haptics';
import { toast } from '@/store/ui';
import type { Colors } from '@/theme/tokens';
import { useTheme } from '@/theme/useTheme';
import { ChatSessionContext } from './ChatSessionContext';

const DARK_SYNTAX = {
  keyword: '#C792EA',
  operator: '#89DDFF',
  punctuation: '#89DDFF',
  string: '#C3E88D',
  number: '#F78C6C',
  constant: '#F78C6C',
  comment: '#6B7280',
  function: '#82AAFF',
  type: '#FFCB6B',
  tag: '#F07178',
  attribute: '#FFCB6B',
  embedded: '#ECECEC',
};
const LIGHT_SYNTAX = {
  keyword: '#CF222E',
  operator: '#0550AE',
  punctuation: '#57606A',
  string: '#0A3069',
  number: '#0550AE',
  constant: '#0550AE',
  comment: '#6E7781',
  function: '#8250DF',
  type: '#953800',
  tag: '#116329',
  attribute: '#0550AE',
  embedded: '#1F2328',
};

function markdownStyle(c: Colors, dark: boolean): MarkdownStyle {
  const body = { fontFamily: 'Inter_400Regular', fontSize: 16, lineHeight: 26, color: c.text };
  const heading = (fontSize: number, lineHeight: number) => ({
    fontFamily: 'Inter_600SemiBold',
    fontSize,
    lineHeight,
    color: c.text,
    marginTop: 18,
    marginBottom: 8,
  });
  return {
    paragraph: { ...body, marginTop: 0, marginBottom: 14 },
    h1: heading(22, 30),
    h2: heading(20, 28),
    h3: heading(18, 26),
    h4: heading(16, 24),
    h5: heading(16, 24),
    h6: heading(15, 22),
    strong: { fontFamily: 'Inter_600SemiBold', fontWeight: 'normal' },
    em: { fontStyle: 'italic' },
    list: { ...body, bulletColor: c.textMuted, markerColor: c.textMuted, itemSpacing: 6, marginBottom: 14, gapWidth: 10 },
    blockquote: { ...body, color: c.textMuted, borderColor: c.border, borderWidth: 3, gapWidth: 12, marginBottom: 14, backgroundColor: 'transparent' },
    code: { fontFamily: 'JetBrainsMono_400Regular', fontSize: 14, color: c.text, backgroundColor: c.surface2, borderColor: 'transparent' },
    codeBlock: {
      fontFamily: 'JetBrainsMono_400Regular',
      fontSize: 13.5,
      lineHeight: 21,
      color: c.text,
      backgroundColor: c.surface,
      borderColor: c.border,
      borderWidth: 1,
      borderRadius: 12,
      padding: 14,
      marginBottom: 14,
      syntaxColors: dark ? DARK_SYNTAX : LIGHT_SYNTAX,
    },
    link: { color: c.accent, underline: false },
    linkVariants: { '^cite:': { color: c.accent, backgroundColor: c.surface2, fontFamily: 'Inter_500Medium', underline: false } },
    table: {
      ...body,
      fontSize: 14.5,
      lineHeight: 21,
      headerFontFamily: 'Inter_600SemiBold',
      headerBackgroundColor: c.surface,
      headerTextColor: c.text,
      rowEvenBackgroundColor: 'transparent',
      rowOddBackgroundColor: 'transparent',
      borderColor: c.border,
      borderWidth: 1,
      borderRadius: 10,
      cellPaddingHorizontal: 12,
      cellPaddingVertical: 8,
      marginBottom: 14,
      horizontalOverflow: 16,
    },
    thematicBreak: { color: c.border, height: 1, marginTop: 10, marginBottom: 20 },
    taskList: { checkedColor: c.accent, borderColor: c.textMuted, checkmarkColor: c.bg },
    math: { color: c.text, fontSize: 17, backgroundColor: 'transparent', marginTop: 4, marginBottom: 14 },
    inlineMath: { color: c.text },
  };
}

export function openLink(url: string) {
  // remend's placeholder for a link whose URL hasn't streamed in yet
  if (url.startsWith('streamdown:')) return;
  const href = normalizeHref(url);
  if (!href) return;
  const fail = () => toast("Couldn't open link", { kind: 'error' });
  // custom tabs only take http(s); mailto/tel/geo/intent go to whatever app handles them
  if (/^https?:/.test(href)) WebBrowser.openBrowserAsync(href).catch(() => Linking.openURL(href).catch(fail));
  else Linking.openURL(href).catch(fail);
}

/**
 * Assistant markdown. While streaming, incomplete syntax is healed (remend) so nothing flickers as raw markup.
 * Code blocks are native: fixed header (language, copy) over a horizontally scrolling pane.
 */
export const Markdown = memo(function Markdown({
  text,
  streaming,
  citeCount = 0,
  onCite,
  selectable = false,
}: {
  text: string;
  streaming: boolean;
  citeCount?: number;
  onCite?: (n: number) => void;
  selectable?: boolean;
}) {
  const { c, dark } = useTheme();
  const chatSession = useContext(ChatSessionContext);
  const style = useMemo(() => markdownStyle(c, dark), [c, dark]);
  const md = useMemo(() => {
    const linked = linkifyMarkdown(text);
    return linkCitations(streaming ? unescapeAutolinks(remend(linked)) : linked, citeCount);
  }, [text, streaming, citeCount]);
  return (
    <EnrichedMarkdownText
      markdown={md}
      flavor="github"
      markdownStyle={style}
      enableBlockContextMenu={false}
      selectable={selectable}
      streamingAnimation={streaming}
      streamingConfig={{ tableMode: 'progressive', codeBlockMode: 'progressive' }}
      allowTrailingMargin={false}
      selectionColor={c.accent + '55'}
      selectionHandleColor={c.accent}
      onLinkPress={({ url }) =>
        url.startsWith('cite:')
          ? onCite?.(Number(url.slice(5)))
          : url.startsWith('chat:')
            ? chatSession ? chatSession.openChat(url.slice(5)) : router.push({ pathname: '/c/[id]', params: { id: url.slice(5) } })
            : openLink(url)
      }
      onCopyPress={() => {
        hx.success();
        toast('Code copied');
      }}
    />
  );
});
