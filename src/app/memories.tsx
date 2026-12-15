import { router } from 'expo-router';
import { ChevronLeft, Plus, Trash, X } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Field, Section } from '@/components/ui/Form';
import { IconButton } from '@/components/ui/IconButton';
import { PressableScale } from '@/components/ui/PressableScale';
import { Sheet, SheetBackGuard, SheetItem } from '@/components/ui/Sheet';
import { hx } from '@/lib/haptics';
import { addMemory, clearMemories, deleteMemory, listMemories, type Memory, rememberOnce, updateMemory } from '@/lib/memories';
import { db, useApp } from '@/store/app';
import { toast } from '@/store/ui';
import { useTheme } from '@/theme/useTheme';

/** One memory, edited in place; saves on blur. */
function MemoryRow({ m, onSave, onDelete }: { m: Memory; onSave: (text: string) => void; onDelete: () => void }) {
  const { c, t } = useTheme();
  const [text, setText] = useState(m.text);
  const commit = () => {
    const v = text.trim();
    if (!v) setText(m.text);
    else if (v !== m.text) onSave(v);
  };
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 4, gap: 4 }}>
      <TextInput
        value={text}
        onChangeText={setText}
        onBlur={commit}
        multiline
        accessibilityLabel="Memory"
        selectionColor={c.accent}
        cursorColor={c.accent}
        style={[t.body, { flex: 1, color: c.text, paddingVertical: 14 }]}
      />
      <IconButton icon={X} label="Delete memory" size={18} color={c.textMuted} onPress={onDelete} />
    </View>
  );
}

export default function MemoriesScreen() {
  const { c, t } = useTheme();
  const insets = useSafeAreaInsets();
  const on = useApp((x) => x.settings.memory);
  const [items, setItems] = useState<Memory[] | null>(null);
  const [draft, setDraft] = useState('');
  const [confirm, setConfirm] = useState(false);

  const reload = () => listMemories(db()).then(setItems);
  useEffect(() => {
    reload();
  }, []);

  const add = async () => {
    const v = draft.trim();
    if (!v) return;
    const m = await rememberOnce(db(), v);
    if (!m) return toast('Already in memory');
    hx.success();
    setDraft('');
    reload();
  };

  const remove = async (m: Memory) => {
    await deleteMemory(db(), m.id);
    reload();
    toast('Memory deleted', {
      action: {
        label: 'Undo',
        onPress: async () => {
          await addMemory(db(), m.text, m.chatId);
          reload();
        },
      },
    });
  };

  const clearAll = async () => {
    await clearMemories(db());
    setConfirm(false);
    hx.success();
    reload();
    toast('All memories cleared');
  };

  return (
    <SheetBackGuard.Provider value>
      <View style={{ flex: 1, backgroundColor: c.bg }}>
        <View style={{ paddingTop: insets.top, height: insets.top + 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 }}>
          <IconButton icon={ChevronLeft} label="Back" size={26} onPress={() => (router.canGoBack() ? router.back() : router.replace('/settings'))} />
        </View>
        <KeyboardAwareScrollView
          bottomOffset={24}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 40 }}
        >
          <Text style={[t.display, { color: c.text, marginTop: 4, marginLeft: 4 }]} accessibilityRole="header">
            Memories
          </Text>
          <Text style={[t.small, { color: c.textMuted, marginTop: 8, marginHorizontal: 4 }]}>
            {on
              ? 'Things the assistant learned about you. They’re added to every chat. Tap one to edit it.'
              : 'Memory is off, so these aren’t used or updated. Turn it on in Settings.'}
          </Text>

          <Section>
            <Field
              label="Add a memory"
              value={draft}
              onChangeText={setDraft}
              onSubmitEditing={add}
              autoCapitalize="sentences"
              autoCorrect
              placeholder="e.g. Prefers metric units"
              returnKeyType="done"
              right={<IconButton icon={Plus} label="Add memory" bg={c.surface2} disabled={!draft.trim()} onPress={add} />}
            />
          </Section>

          {items && items.length === 0 && (
            <Text style={[t.small, { color: c.textFaint, textAlign: 'center', marginTop: 32 }]}>No memories yet. Chat as usual, or say “remember that…”.</Text>
          )}
          {!!items?.length && (
            <Animated.View layout={LinearTransition} entering={FadeIn} exiting={FadeOut}>
              <Section title={`${items.length} saved`}>
                {items.map((m) => (
                  <MemoryRow
                    key={m.id}
                    m={m}
                    onSave={(text) => updateMemory(db(), m.id, text).then(reload)}
                    onDelete={() => remove(m)}
                  />
                ))}
              </Section>
              <Section>
                <PressableScale
                  to={0.99}
                  onPress={() => setConfirm(true)}
                  accessibilityRole="button"
                  style={{ minHeight: 52, justifyContent: 'center', paddingHorizontal: 16 }}
                >
                  <Text style={[t.body, { color: c.danger }]}>Clear all memories</Text>
                </PressableScale>
              </Section>
            </Animated.View>
          )}
        </KeyboardAwareScrollView>

        <Sheet open={confirm} onClose={() => setConfirm(false)} title="Clear all memories?">
          <Text style={[t.small, { color: c.textMuted, paddingHorizontal: 20, paddingBottom: 12 }]}>
            The assistant forgets everything it learned about you. Your chats stay. This can’t be undone.
          </Text>
          <SheetItem icon={Trash} label="Clear memories" destructive onPress={clearAll} />
        </Sheet>
      </View>
    </SheetBackGuard.Provider>
  );
}
