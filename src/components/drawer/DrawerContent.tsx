import { router } from 'expo-router';
import type { DrawerContentComponentProps } from 'expo-router/drawer';
import { Plus, Search, Settings, SquarePen, X } from 'lucide-react-native';
import { useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import Animated, { FadeIn, FadeOut, useAnimatedStyle, useSharedValue, ZoomIn, ZoomOut } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { IconButton } from '@/components/ui/IconButton';
import { groupChats } from '@/lib/dates';
import type { Chat } from '@/lib/db';
import { hx } from '@/lib/haptics';
import { useApp } from '@/store/app';
import { startNewChat, useChat } from '@/store/chat';
import { moveChat, newFolder, useHidden } from '@/store/chats';
import { useTheme } from '@/theme/useTheme';

import { type ChatSheetState, ChatSheets } from './ChatSheets';
import { ChatDrag, ChatRow } from './ChatRow';
import { FolderRow } from './FolderRow';
import { SearchResults } from './SearchResults';

export function DrawerContent({ state, navigation }: DrawerContentComponentProps) {
  const { c, t } = useTheme();
  const insets = useSafeAreaInsets();
  const chats = useApp((s) => s.chats);
  const folders = useApp((s) => s.folders);
  const hidden = useHidden((s) => s.ids);
  const [query, setQuery] = useState('');
  const [sheet, setSheet] = useState<ChatSheetState>(null);
  const [editingFolder, setEditingFolder] = useState<string | null>(null);

  const route = state.routes[state.index];
  const newChatId = useChat((s) => s.newChatId);
  const activeId = route.name === 'c/[id]' ? (route.params as { id?: string } | undefined)?.id : (newChatId ?? undefined);

  const visible = useMemo(() => chats.filter((ch) => !hidden.has(ch.id)), [chats, hidden]);
  const sections = useMemo(() => groupChats(visible), [visible]);
  const byFolder = useMemo(() => {
    const m = new Map<string, Chat[]>();
    for (const ch of visible) if (ch.folderId) m.set(ch.folderId, [...(m.get(ch.folderId) ?? []), ch]);
    return m;
  }, [visible]);

  const openChat = (id: string, m?: string) => {
    router.navigate({ pathname: '/c/[id]', params: m ? { id, m } : { id } });
    navigation.closeDrawer();
  };
  const onChat = (ch: Chat) => openChat(ch.id);
  const onChatLong = (ch: Chat) => setSheet({ kind: 'chat', chat: ch });
  const searching = query.trim().length > 0;

  // Drag a held chat onto a folder. Folder rects are in scroll-content coordinates and the finger in window
  // coordinates, so hit-testing goes through the list's window top and the live scroll offset.
  const scroll = useRef<ScrollView>(null);
  const rects = useRef(new Map<string, { y: number; h: number }>());
  const list = useRef({ top: 0, h: 0, offset: 0, content: 0, y: 0, timer: undefined as ReturnType<typeof setInterval> | undefined });
  const held = useRef<Chat | null>(null);
  const [lifted, setLifted] = useState<Chat | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const ghostY = useSharedValue(0);
  const ghost = useAnimatedStyle(() => ({ transform: [{ translateY: ghostY.value }] }));
  const drag = useMemo(() => {
    const hit = (y: number) => {
      const cy = y - list.current.top + list.current.offset;
      return (
        useApp.getState().folders.find((f) => {
          const r = rects.current.get(f.id);
          return r && cy >= r.y && cy < r.y + r.h;
        })?.id ?? null
      );
    };
    const follow = (y: number) => {
      list.current.y = y;
      ghostY.set(y - list.current.top - 22);
      setOver(hit(y));
    };
    // Holding near the top/bottom edge scrolls the list so off-screen folders are reachable.
    const autoScroll = () => {
      const L = list.current;
      const v = L.y < L.top + 56 ? -14 : L.y > L.top + L.h - 56 ? 14 : 0;
      const next = Math.max(0, Math.min(L.content - L.h, L.offset + v));
      if (next === L.offset) return;
      L.offset = next;
      scroll.current?.scrollTo({ y: next, animated: false });
      setOver(hit(L.y));
    };
    return {
      start: (ch: Chat, y: number) => {
        held.current = ch;
        setLifted(ch);
        follow(y);
        list.current.timer = setInterval(autoScroll, 16);
      },
      move: follow,
      end: (drop: boolean) => {
        const ch = held.current;
        const id = drop ? hit(list.current.y) : null;
        clearInterval(list.current.timer);
        held.current = null;
        setLifted(null);
        setOver(null);
        if (ch && id && id !== ch.folderId) {
          hx.tick();
          moveChat(ch.id, id);
        }
        return !!id;
      },
    };
  }, [ghostY]);

  return (
    <View style={{ flex: 1, backgroundColor: c.bg, paddingTop: insets.top + 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 12, paddingRight: 6, paddingBottom: 8 }}>
        <View
          style={{
            flex: 1,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            height: 42,
            borderRadius: 21,
            backgroundColor: c.surface,
            paddingHorizontal: 14,
          }}
        >
          <Search size={17} color={c.textFaint} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search"
            placeholderTextColor={c.textFaint}
            selectionColor={c.accent}
            cursorColor={c.accent}
            returnKeyType="search"
            accessibilityLabel="Search chats"
            style={[t.body, { flex: 1, color: c.text, padding: 0, fontSize: 15 }]}
          />
          {searching && (
            <Animated.View entering={ZoomIn.duration(140)} exiting={ZoomOut.duration(120)}>
              <Pressable
                accessibilityLabel="Clear search"
                hitSlop={12}
                onPress={() => setQuery('')}
                style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: c.textFaint, alignItems: 'center', justifyContent: 'center' }}
              >
                <X size={13} color={c.bg} strokeWidth={3} />
              </Pressable>
            </Animated.View>
          )}
        </View>
        <IconButton
          icon={SquarePen}
          label="New chat"
          haptic="tick"
          delayLongPress={2000}
          onLongPress={() => {
            navigation.closeDrawer();
            router.push({ pathname: '/private', params: { new: 'chat' } });
          }}
          onPress={() => {
            startNewChat();
            router.navigate('/');
            navigation.closeDrawer();
          }}
        />
        <IconButton icon={X} label="Close chats" onPress={() => navigation.closeDrawer()} />
      </View>

      {searching ? (
        <Animated.View key="search" entering={FadeIn.duration(140)} exiting={FadeOut.duration(100)} style={{ flex: 1 }}>
          <SearchResults query={query} onOpen={openChat} />
        </Animated.View>
      ) : (
        <Animated.View key="list" entering={FadeIn.duration(140)} exiting={FadeOut.duration(100)} style={{ flex: 1 }}>
          <ChatDrag.Provider value={drag}>
            <ScrollView
              ref={scroll}
              scrollEnabled={!lifted}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 24 }}
              onLayout={(e) => e.currentTarget.measureInWindow((_x, top, _w, h) => Object.assign(list.current, { top, h }))}
              onContentSizeChange={(_w, h) => (list.current.content = h)}
              onScroll={(e) => (list.current.offset = e.nativeEvent.contentOffset.y)}
              scrollEventThrottle={16}
            >
              <SectionHeader
                title="Folders"
                action={
                  <IconButton
                    icon={Plus}
                    label="New folder"
                    size={17}
                    diameter={32}
                    color={c.textMuted}
                    onPress={async () => {
                      hx.tick();
                      setEditingFolder((await newFolder()).id);
                    }}
                  />
                }
              />
              {folders.map((f) => (
                <FolderRow
                  key={f.id}
                  folder={f}
                  chats={byFolder.get(f.id) ?? []}
                  activeId={activeId}
                  editing={editingFolder === f.id}
                  onEdited={() => setEditingFolder(null)}
                  onOpenChat={onChat}
                  onChatLongPress={onChatLong}
                  onLongPress={(folder) => setSheet({ kind: 'folder', folder })}
                  dropTarget={over === f.id}
                  onLayout={(e) => rects.current.set(f.id, { y: e.nativeEvent.layout.y, h: e.nativeEvent.layout.height })}
                />
              ))}
              {sections.map((s) => (
                <View key={s.key}>
                  <SectionHeader title={s.title} />
                  {s.data.map((ch) => (
                    <ChatRow key={ch.id} chat={ch} active={ch.id === activeId} onPress={onChat} onLongPress={onChatLong} />
                  ))}
                </View>
              ))}
              {!visible.length && <Text style={[t.small, { color: c.textFaint, paddingHorizontal: 12, paddingTop: 24 }]}>Your chats will appear here.</Text>}
            </ScrollView>
          </ChatDrag.Provider>
          {lifted && (
            <Animated.View
              pointerEvents="none"
              style={[
                ghost,
                { position: 'absolute', top: 0, left: 8, right: 8, minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 10 },
                { backgroundColor: c.surface2, boxShadow: '0 6px 18px rgba(0,0,0,0.25)' },
              ]}
            >
              <Text style={[t.body, { color: c.text, fontSize: 15 }]} numberOfLines={1}>
                {lifted.title}
              </Text>
            </Animated.View>
          )}
        </Animated.View>
      )}

      <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingBottom: insets.bottom + 6, paddingTop: 6, paddingHorizontal: 8 }}>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            navigation.closeDrawer();
            router.push('/settings');
          }}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            minHeight: 48,
            paddingHorizontal: 12,
            borderRadius: 10,
            backgroundColor: pressed ? c.surface : 'transparent',
          })}
        >
          <Settings size={19} color={c.textMuted} />
          <Text style={[t.body, { color: c.text, fontSize: 15 }]}>Settings</Text>
        </Pressable>
      </View>

      <ChatSheets
        state={sheet}
        set={setSheet}
        onRenameFolder={(f) => setEditingFolder(f.id)}
        onDeleted={(id) => {
          if (id === activeId) {
            startNewChat();
            router.navigate('/');
          }
        }}
      />
    </View>
  );
}

function SectionHeader({ title, action }: { title: string; action?: React.ReactNode }) {
  const { c, t } = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingLeft: 12,
        paddingRight: 2,
        paddingTop: 18,
        paddingBottom: 4,
        minHeight: 36,
      }}
    >
      <Text style={[t.caption, { color: c.textFaint }]} accessibilityRole="header">
        {title}
      </Text>
      {action}
    </View>
  );
}
