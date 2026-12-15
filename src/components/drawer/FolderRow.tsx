import { ChevronRight, Folder as FolderIcon } from 'lucide-react-native';
import { useState } from 'react';
import { type LayoutChangeEvent, Pressable, Text, TextInput, View } from 'react-native';
import Animated, { LinearTransition, useAnimatedStyle, withSpring } from 'react-native-reanimated';

import type { Chat, Folder } from '@/lib/db';
import { hx } from '@/lib/haptics';
import { renameFolder } from '@/store/chats';
import { snappy, spring } from '@/theme/motion';
import { useTheme } from '@/theme/useTheme';

import { ChatRow } from './ChatRow';

export function FolderRow({
  folder,
  chats,
  activeId,
  editing,
  onEdited,
  onOpenChat,
  onChatLongPress,
  onLongPress,
  dropTarget,
  onLayout,
}: {
  folder: Folder;
  chats: Chat[];
  activeId?: string;
  editing: boolean;
  onEdited: () => void;
  onOpenChat: (c: Chat) => void;
  onChatLongPress: (c: Chat) => void;
  onLongPress: (f: Folder) => void;
  /** a dragged chat is hovering this folder */
  dropTarget?: boolean;
  onLayout?: (e: LayoutChangeEvent) => void;
}) {
  const { c, t } = useTheme();
  const [open, setOpen] = useState(chats.some((x) => x.id === activeId));
  const [draft, setName] = useState<string | null>(null);
  const name = draft ?? folder.name;
  const chevron = useAnimatedStyle(() => ({ transform: [{ rotate: withSpring(open ? '90deg' : '0deg', snappy) }] }), [open]);

  const commit = () => {
    renameFolder(folder.id, name || folder.name);
    setName(null);
    onEdited();
  };

  return (
    <Animated.View
      layout={LinearTransition.springify().damping(spring.damping).stiffness(spring.stiffness)}
      onLayout={onLayout}
      style={{ borderRadius: 10, backgroundColor: dropTarget ? c.surface2 : 'transparent' }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${folder.name}, ${chats.length} chats`}
        onPress={() => {
          hx.tick();
          setOpen((o) => !o);
        }}
        onLongPress={() => {
          hx.light();
          onLongPress(folder);
        }}
        delayLongPress={350}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          minHeight: 44,
          paddingHorizontal: 12,
          borderRadius: 10,
          backgroundColor: pressed ? c.surface : 'transparent',
        })}
      >
        <Animated.View style={chevron}>
          <ChevronRight size={14} color={c.textFaint} strokeWidth={2.4} />
        </Animated.View>
        <FolderIcon size={17} color={c.textMuted} strokeWidth={1.9} />
        {editing ? (
          <TextInput
            autoFocus
            value={name}
            onChangeText={setName}
            onBlur={commit}
            onSubmitEditing={commit}
            selectTextOnFocus
            selectionColor={c.accent}
            style={[t.body, { flex: 1, color: c.text, fontSize: 15, padding: 0 }]}
          />
        ) : (
          <Text style={[t.bodyMedium, { flex: 1, color: c.text, fontSize: 15 }]} numberOfLines={1}>
            {folder.name}
          </Text>
        )}
        <Text style={[t.caption, { color: c.textFaint }]}>{chats.length || ''}</Text>
      </Pressable>
      {open && (
        <View>
          {chats.map((ch) => (
            <ChatRow key={ch.id} chat={ch} indent active={ch.id === activeId} onPress={onOpenChat} onLongPress={onChatLongPress} />
          ))}
          {!chats.length && <Text style={[t.small, { color: c.textFaint, marginLeft: 46, paddingVertical: 8 }]}>Empty — hold a chat and drag it here</Text>}
        </View>
      )}
    </Animated.View>
  );
}
