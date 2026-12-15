import { MessageSquare } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';

import { Highlight } from '@/components/Highlight';
import { search, type SearchHit } from '@/lib/db';
import { db } from '@/store/app';
import { useTheme } from '@/theme/useTheme';

export function SearchResults({ query, onOpen }: { query: string; onOpen: (chatId: string, messageId?: string) => void }) {
  const { c, t } = useTheme();
  const [hits, setHits] = useState<SearchHit[] | null>(null);

  useEffect(() => {
    const h = setTimeout(() => {
      search(db(), query)
        .then(setHits)
        .catch(() => setHits([]));
    }, 150);
    return () => clearTimeout(h);
  }, [query]);

  if (!hits) return null;
  if (!hits.length)
    return (
      <Text style={[t.small, { color: c.textMuted, padding: 20 }]} accessibilityLiveRegion="polite">
        No results for “{query.trim()}”
      </Text>
    );
  return (
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 16 }}>
      {hits.map((h, i) => (
        <Pressable
          key={`${h.chatId}-${h.messageId ?? 't'}-${i}`}
          accessibilityRole="button"
          onPress={() => onOpen(h.chatId, h.messageId ?? undefined)}
          style={({ pressed }) => ({ flexDirection: 'row', gap: 12, padding: 12, borderRadius: 12, backgroundColor: pressed ? c.surface : 'transparent' })}
        >
          <MessageSquare size={16} color={c.textFaint} style={{ marginTop: 3 }} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[t.bodyMedium, { color: c.text, fontSize: 15 }]} numberOfLines={1}>
              {h.chatTitle}
            </Text>
            {!!h.snippet && (
              <Highlight text={h.snippet} numberOfLines={2} style={[t.small, { color: c.textMuted }]} hl={{ color: c.text, fontFamily: 'Inter_600SemiBold' }} />
            )}
          </View>
        </Pressable>
      ))}
    </ScrollView>
  );
}
