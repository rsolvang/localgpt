import { BottomSheetTextInput } from '@gorhom/bottom-sheet';
import { Check, FolderInput, FolderMinus, FolderPlus, Pencil, Pin, PinOff, Share, Trash } from 'lucide-react-native';
import { useState } from 'react';
import { Text, View } from 'react-native';

import { ShareSheet } from '@/components/chat/ShareSheet';
import { PressableScale } from '@/components/ui/PressableScale';
import { Sheet, SheetDivider, SheetItem } from '@/components/ui/Sheet';
import type { Chat, Folder } from '@/lib/db';
import { useApp } from '@/store/app';
import { deleteChatWithUndo, deleteFolder, moveChat, newFolder, renameChat, togglePin } from '@/store/chats';
import { useTheme } from '@/theme/useTheme';

export type ChatSheetState = { kind: 'chat' | 'rename' | 'move' | 'share'; chat: Chat } | { kind: 'folder'; folder: Folder } | null;

/** All drawer bottom sheets, driven by one piece of state so only one is ever open. */
export function ChatSheets({
  state,
  set,
  onRenameFolder,
  onDeleted,
}: {
  state: ChatSheetState;
  set: (s: ChatSheetState) => void;
  onRenameFolder: (f: Folder) => void;
  onDeleted: (id: string) => void;
}) {
  const sharingEnabled = useApp((s) => !!s.settings.shareUrl.trim());
  const close = () => set(null);
  const chat = state && 'chat' in state ? state.chat : null;
  const folder = state?.kind === 'folder' ? state.folder : null;
  return (
    <>
      <Sheet open={state?.kind === 'chat'} onClose={close} title={chat?.title}>
        {chat && (
          <>
            <SheetItem icon={Pencil} label="Rename" onPress={() => set({ kind: 'rename', chat })} />
            <SheetItem icon={FolderInput} label="Move to folder" onPress={() => set({ kind: 'move', chat })} />
            {sharingEnabled && <SheetItem icon={Share} label="Share" onPress={() => set({ kind: 'share', chat })} />}
            <SheetItem
              icon={chat.pinned ? PinOff : Pin}
              label={chat.pinned ? 'Unpin' : 'Pin'}
              onPress={() => {
                togglePin(chat);
                close();
              }}
            />
            <SheetDivider />
            <SheetItem
              icon={Trash}
              label="Delete"
              destructive
              onPress={() => {
                close();
                deleteChatWithUndo(chat.id, () => onDeleted(chat.id));
              }}
            />
          </>
        )}
      </Sheet>
      <RenameSheet open={state?.kind === 'rename'} chat={chat} onClose={close} />
      <ShareSheet open={state?.kind === 'share'} chatId={chat?.id ?? null} onClose={close} />
      <MoveSheet open={state?.kind === 'move'} chat={chat} onClose={close} onCreated={onRenameFolder} />
      <Sheet open={!!folder} onClose={close} title={folder?.name}>
        {folder && (
          <>
            <SheetItem
              icon={Pencil}
              label="Rename"
              onPress={() => {
                close();
                onRenameFolder(folder);
              }}
            />
            <SheetItem
              icon={Trash}
              label="Delete folder"
              destructive
              onPress={() => {
                deleteFolder(folder.id);
                close();
              }}
            />
            <FolderNote />
          </>
        )}
      </Sheet>
    </>
  );
}

function FolderNote() {
  const { c, t } = useTheme();
  return (
    <Text style={[t.caption, { color: c.textFaint, fontFamily: 'Inter_400Regular', paddingHorizontal: 20, paddingTop: 4 }]}>
      Deleting a folder keeps its chats.
    </Text>
  );
}

function RenameSheet({ open, chat, onClose }: { open: boolean; chat: Chat | null; onClose: () => void }) {
  const { c, t } = useTheme();
  const [draft, setDraft] = useState<string | null>(null);
  const title = draft ?? chat?.title ?? '';
  const close = () => {
    setDraft(null);
    onClose();
  };
  const save = () => {
    if (chat) renameChat(chat.id, title);
    close();
  };
  return (
    <Sheet open={open} onClose={close} title="Rename chat">
      <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 20, alignItems: 'center' }}>
        <BottomSheetTextInput
          value={title}
          onChangeText={setDraft}
          autoFocus
          selectTextOnFocus
          onSubmitEditing={save}
          returnKeyType="done"
          selectionColor={c.accent}
          style={[t.body, { flex: 1, color: c.text, backgroundColor: c.surface2, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12 }]}
        />
        <PressableScale
          haptic="tick"
          onPress={save}
          accessibilityRole="button"
          accessibilityLabel="Save name"
          style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: c.text, alignItems: 'center', justifyContent: 'center' }}
        >
          <Check size={22} color={c.bg} strokeWidth={2.4} />
        </PressableScale>
      </View>
    </Sheet>
  );
}

function MoveSheet({ open, chat, onClose, onCreated }: { open: boolean; chat: Chat | null; onClose: () => void; onCreated: (f: Folder) => void }) {
  const { c } = useTheme();
  const folders = useApp((s) => s.folders);
  const move = (id: string | null) => {
    if (chat) moveChat(chat.id, id);
    onClose();
  };
  return (
    <Sheet open={open} onClose={onClose} title="Move to folder" scroll>
      {folders.map((f) => (
        <SheetItem
          key={f.id}
          label={f.name}
          onPress={() => move(f.id)}
          selected={chat?.folderId === f.id}
          right={chat?.folderId === f.id ? <Check size={18} color={c.accent} /> : null}
        />
      ))}
      <SheetItem
        icon={FolderPlus}
        label="New folder…"
        onPress={async () => {
          const f = await newFolder();
          move(f.id);
          onCreated(f);
        }}
      />
      {chat?.folderId && <SheetItem icon={FolderMinus} label="Remove from folder" onPress={() => move(null)} />}
    </Sheet>
  );
}
