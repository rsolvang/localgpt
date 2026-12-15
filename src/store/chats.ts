import { keepWorkRunning } from '@/lib/chatBackground';
import { create } from 'zustand';

import { deleteAttachmentFiles } from '@/lib/attachments';
import { deleteCodeSession } from '@/lib/code';
import * as q from '@/lib/db';

import { db, settings, useApp } from './app';
import { revokeLinks } from './shares';
import { toast } from './ui';

const refresh = () => useApp.getState().refreshChats();

/** Chats hidden while their delete can still be undone. */
export const useHidden = create<{ ids: Set<string> }>(() => ({ ids: new Set() }));
const hide = (id: string, on: boolean) =>
  useHidden.setState((s) => {
    const ids = new Set(s.ids);
    if (on) ids.add(id);
    else ids.delete(id);
    return { ids };
  });

export async function deleteChatWithUndo(id: string, onDeleted?: () => void) {
  const release = keepWorkRunning('Deleting conversation');
  hide(id, true);
  onDeleted?.();
  let undone = false;
  toast('Chat deleted', {
    action: {
      label: 'Undo',
      onPress: () => {
        undone = true;
        release();
        hide(id, false);
      },
    },
  });
  setTimeout(async () => {
    if (undone) return;
    try {
      await revokeLinks([id]);
      const uris = await q.attachmentUris(db(), id);
      await q.deleteChat(db(), id);
      deleteAttachmentFiles(uris);
      if (settings().codeUrl.trim()) deleteCodeSession(settings().codeUrl, id);
      hide(id, false);
      refresh();
    } catch (e) {
      hide(id, false);
      toast(`Couldn't delete: ${(e as Error).message}`, { kind: 'error' });
    } finally { release(); }
  }, 5200);
}

export async function renameChat(id: string, title: string) {
  if (!title.trim()) return;
  await q.updateChat(db(), id, { title: title.trim() });
  await refresh();
}
export async function moveChat(id: string, folderId: string | null) {
  await q.updateChat(db(), id, { folderId });
  await refresh();
}
export async function togglePin(chat: q.Chat) {
  await q.updateChat(db(), chat.id, { pinned: !chat.pinned });
  await refresh();
}
export async function newFolder(name = 'New folder') {
  const f = await q.createFolder(db(), name);
  await refresh();
  return f;
}
export async function renameFolder(id: string, name: string) {
  if (!name.trim()) return;
  await q.renameFolder(db(), id, name.trim());
  await refresh();
}
export async function deleteFolder(id: string) {
  await q.deleteFolder(db(), id);
  await refresh();
}
