import { router, useNavigation } from 'expo-router';
import { DrawerActions } from 'expo-router/react-navigation';
import { ArrowLeft, ChevronDown, Lock, Menu, Share, SquarePen } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { Keyboard, Text, View } from 'react-native';
import Animated, { FadeIn, type SharedValue, useAnimatedStyle } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PickerSheet } from '@/components/settings/PickerSheet';
import { IconButton } from '@/components/ui/IconButton';
import { PressableScale } from '@/components/ui/PressableScale';
import { updateChat } from '@/lib/db';
import { listModels, prettyModel } from '@/lib/llm';
import { db, useApp } from '@/store/app';
import { startNewChat } from '@/store/chat';
import { useTheme } from '@/theme/useTheme';

import { ShareSheet } from './ShareSheet';

export function ChatHeader({ chatId, scrollY, privateChat }: { chatId: string | null; scrollY: SharedValue<number>; privateChat?: { title: string; model?: string; onBack: () => void; onClear: () => void; onNew: () => void; onHistory: () => void; onRename: () => void; onModel: (model: string) => Promise<void>; busy: boolean } }) {
  const { c, t } = useTheme();
  const insets = useSafeAreaInsets();
  const nav = useNavigation();
  const chat = useApp((s) => (!privateChat && chatId ? s.chats.find((x) => x.id === chatId) : undefined));
  const defaultModel = useApp((s) => s.settings.model);
  const serverUrl = useApp((s) => s.settings.serverUrl);
  const [picking, setPicking] = useState(false);
  const [sharing, setSharing] = useState(false);
  const sharingEnabled = useApp((s) => !!s.settings.shareUrl.trim());
  const canShare = !!chat && sharingEnabled;
  const serverModel = useApp((s) => s.server?.model);
  const model = privateChat?.model ?? chat?.model ?? defaultModel ?? serverModel;
  const load = useCallback(() => listModels(serverUrl), [serverUrl]);
  const border = useAnimatedStyle(() => ({ opacity: Math.min(1, scrollY.value / 12) }));

  return (
    <View style={{ paddingTop: insets.top, backgroundColor: c.bg, zIndex: 2 }}>
      <View style={{ height: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 }}>
        <IconButton icon={privateChat ? ArrowLeft : Menu} label={privateChat ? 'Back' : 'Open chats'} delayLongPress={2000} onLongPress={privateChat?.onClear} onPress={() => {
            Keyboard.dismiss();
            if (privateChat) privateChat.onBack(); else nav.dispatch(DrawerActions.toggleDrawer());
          }} />
        {/* keeps the model name centered against the two buttons on the right */}
        {(canShare || privateChat) && <View style={{ width: 40 }} />}
        <PressableScale
          to={0.96}
          haptic="tick"
          accessibilityRole="button"
          accessibilityLabel={`Model: ${model ? prettyModel(model) : 'server default'}. Change model`}
          onPress={() => setPicking(true)}
          onLongPress={privateChat?.onRename}
          style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Text style={[t.title, { color: c.text }]} numberOfLines={1}>
              {model ? prettyModel(model) : 'localGPT'}
            </Text>
            <ChevronDown size={16} color={c.textMuted} strokeWidth={2.2} />
          </View>
          {privateChat && <Text numberOfLines={1} style={[t.caption, { color: c.accent, maxWidth: 240 }]}>Private · {privateChat.title}</Text>}
          {chat && chat.title !== 'New chat' && (
            <Animated.Text
              key={chat.title}
              entering={FadeIn.duration(260)}
              style={[t.caption, { color: c.textFaint, fontFamily: 'Inter_400Regular', maxWidth: 240 }]}
              numberOfLines={1}
            >
              {chat.title}
            </Animated.Text>
          )}
        </PressableScale>
        {canShare && <IconButton icon={Share} label="Share chat" haptic="tick" onPress={() => setSharing(true)} />}
        {privateChat && <IconButton icon={Lock} label="Private chats" disabled={privateChat.busy} onPress={privateChat.onHistory} />}
        <IconButton
          icon={SquarePen}
          label="New chat"
          haptic="tick"
          disabled={privateChat?.busy}
          delayLongPress={2000}
          onLongPress={() => {
            Keyboard.dismiss();
            if (privateChat) privateChat.onNew(); else router.push({ pathname: '/private', params: { new: 'chat' } });
          }}
          onPress={() => {
            if (privateChat) { privateChat.onNew(); return; }
            startNewChat();
            router.navigate('/');
          }}
        />
      </View>
      <Animated.View style={[{ height: 1, backgroundColor: c.border }, border]} />
      {!privateChat && <ShareSheet chatId={chatId} open={sharing} onClose={() => setSharing(false)} />}
      <PickerSheet
        open={picking}
        onClose={() => setPicking(false)}
        title="Model"
        load={load}
        value={model ?? null}
        format={prettyModel}
        onPick={async (m) => {
          if (privateChat) await privateChat.onModel(m);
          else {
            useApp.getState().set('model', m);
            if (!chatId) return;
            await updateChat(db(), chatId, { model: m });
            await useApp.getState().refreshChats();
          }
        }}
      />
    </View>
  );
}
