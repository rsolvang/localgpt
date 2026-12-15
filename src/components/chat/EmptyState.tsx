import { router } from 'expo-router';
import { CloudOff, FileText, ImageIcon, Lightbulb, Newspaper, PenLine } from 'lucide-react-native';
import { Text, View } from 'react-native';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';

import { PressableScale } from '@/components/ui/PressableScale';
import { hostOf } from '@/lib/citations';
import { useApp } from '@/store/app';
import { useTheme } from '@/theme/useTheme';

export type Suggestion = { icon: typeof Lightbulb; title: string; detail: string; prompt: string; action?: 'search' | 'attach' | 'image' };

const SUGGESTIONS: Suggestion[] = [
  { icon: Lightbulb, title: 'Explain a concept', detail: 'like I’m new to it', prompt: 'Explain how ' },
  { icon: Newspaper, title: 'What’s in the news', detail: 'today, with sources', prompt: 'What are the most important news stories today?', action: 'search' },
  { icon: FileText, title: 'Summarize a document', detail: 'PDF, Word or text', prompt: 'Summarize this document: ', action: 'attach' },
  { icon: PenLine, title: 'Help me write', detail: 'an email, a post, a note', prompt: 'Help me write ' },
];
const IMAGE_SUGGESTION: Suggestion = { icon: ImageIcon, title: 'Create an image', detail: 'describe it, I’ll draw it', prompt: '', action: 'image' };

export function EmptyState({ onSuggestion }: { onSuggestion: (s: Suggestion) => void }) {
  const { c, t } = useTheme();
  const server = useApp((s) => s.server);
  const url = useApp((s) => s.settings.serverUrl);
  const imagesOn = useApp((s) => !!s.settings.imageUrl?.trim());
  // with image creation on, it takes the first slot: explaining a concept is what people try anyway
  const searchOn = useApp((s) => s.settings.searchProvider !== 'off');
  const suggestions = (imagesOn ? [IMAGE_SUGGESTION, ...SUGGESTIONS.slice(1)] : SUGGESTIONS)
    .filter((item) => searchOn || item.action !== 'search');
  return (
    <View style={{ flex: 1, justifyContent: 'center', paddingHorizontal: 20, gap: 28 }}>
      {server && !server.reachable && (
        <Animated.View
          entering={FadeIn.duration(220)}
          style={{ flexDirection: 'row', gap: 12, backgroundColor: c.surface, borderRadius: 16, padding: 14, alignItems: 'center' }}
        >
          <CloudOff size={20} color={c.textMuted} />
          <View style={{ flex: 1 }}>
            <Text style={[t.bodyMedium, { color: c.text, fontSize: 15 }]}>{server.authFailed ? 'Reconnect this phone' : `Can’t reach ${hostOf(url)}`}</Text>
            <Text style={[t.small, { color: c.textMuted }]}>{server.authFailed ? 'Your server rejected the saved key. Open Settings to pair again or enter a new key.' : 'Check that your model is running and this phone can reach your computer.'}</Text>
          </View>
          <PressableScale
            haptic="tick"
            onPress={() => router.push('/settings')}
            accessibilityRole="button"
            style={{ paddingHorizontal: 12, height: 34, borderRadius: 17, backgroundColor: c.surface2, justifyContent: 'center' }}
          >
            <Text style={[t.small, { color: c.text, fontFamily: 'Inter_600SemiBold' }]}>Settings</Text>
          </PressableScale>
        </Animated.View>
      )}
      <Animated.Text entering={FadeIn.duration(260)} style={[t.display, { color: c.text, textAlign: 'center' }]} accessibilityRole="header">
        What can I help with?
      </Animated.Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        {suggestions.map((s, i) => (
          <Animated.View
            key={s.title}
            entering={FadeInDown.delay(80 + i * 60)
              .springify()
              .damping(26)
              .stiffness(200)}
            style={{ width: '48.5%', flexGrow: 1 }}
          >
            <PressableScale
              haptic="tick"
              accessibilityRole="button"
              accessibilityLabel={`${s.title}, ${s.detail}`}
              onPress={() => onSuggestion(s)}
              style={{ backgroundColor: c.surface, borderRadius: 16, padding: 14, gap: 10, minHeight: 96 }}
            >
              <s.icon size={18} color={c.textMuted} />
              <View>
                <Text style={[t.bodyMedium, { color: c.text, fontSize: 15 }]}>{s.title}</Text>
                <Text style={[t.small, { color: c.textMuted }]}>{s.detail}</Text>
              </View>
            </PressableScale>
          </Animated.View>
        ))}
      </View>
    </View>
  );
}
