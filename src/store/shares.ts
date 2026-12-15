import { withBackgroundWork } from '@/lib/chatBackground';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

import * as q from '@/lib/db';
import { getSecret } from '@/lib/settings';
import { buildMessages, createShare, fingerprint, revokeShare, type ShareImage, updateShare } from '@/lib/share';

import { db, settings, useApp } from './app';

/** Longest edge of a shared image: plenty for a web page, and keeps a chat with many images under the upload limit. */
const MAX_EDGE = 1600;

async function toImage(a: q.Attachment): Promise<ShareImage | null> {
  if (!new File(a.uri).exists) return null;
  const probe = await ImageManipulator.manipulate(a.uri).renderAsync();
  const k = Math.min(1, MAX_EDGE / Math.max(probe.width, probe.height));
  const img = k < 1 ? await ImageManipulator.manipulate(a.uri).resize({ width: Math.round(probe.width * k) }).renderAsync() : probe;
  const out = await img.saveAsync({ compress: 0.82, format: SaveFormat.JPEG, base64: true });
  return out.base64 ? { data: out.base64, mime: 'image/jpeg', width: out.width, height: out.height, name: a.name } : null;
}

export const getShareLink = (chatId: string) => q.getShare(db(), chatId);

/** Whether the shared snapshot is behind the chat. */
export async function shareIsStale(link: q.ShareLink) {
  return fingerprint(await q.listMessages(db(), link.chatId)) !== link.fingerprint;
}

/** Creates the chat's link, or brings an existing one up to date (same URL). */
export async function shareChat(chatId: string): Promise<q.ShareLink> {
  return withBackgroundWork('Updating shared links', () => shareChatImpl(chatId));
}

async function shareChatImpl(chatId: string): Promise<q.ShareLink> {
  const chat = await q.getChat(db(), chatId);
  if (!chat) throw new Error('Chat not found');
  const prev = await q.getShare(db(), chatId);
  const base = prev?.base ?? settings().shareUrl;
  if (!base) throw new Error('Set a share server in Settings → Sharing');
  const token = await getSecret('shareToken');
  if (!token) throw new Error('Add the share token in Settings → Sharing');
  const ms = await q.listMessages(db(), chatId);
  const messages = await buildMessages(ms, toImage);
  if (!messages.length) throw new Error('Nothing to share yet');
  const up = { title: chat.title, model: chat.model ?? settings().model ?? useApp.getState().server?.model, createdAt: chat.createdAt, messages };
  let res: { id: string; url: string };
  try {
    res = prev ? await updateShare(base, token, prev.id, up) : await createShare(base, token, up);
  } catch (e) {
    // deleted on the server (or by another phone): make a new link
    if (prev && (e as { status?: number }).status === 404) res = await createShare(base, token, up);
    else throw e;
  }
  const now = Date.now();
  const link: q.ShareLink = { chatId, id: res.id, url: res.url, base, fingerprint: fingerprint(ms), sharedAt: prev?.id === res.id ? prev.sharedAt : now, updatedAt: now };
  await q.saveShare(db(), link);
  return link;
}

/** Deletes the link on the server; the local record goes only once the server agrees (or the link is already gone). */
export async function unshareChat(chatId: string) {
  return withBackgroundWork('Updating shared links', () => unshareChatImpl(chatId));
}

async function unshareChatImpl(chatId: string) {
  const link = await q.getShare(db(), chatId);
  if (!link) return;
  await revokeShare(link.base, await getSecret('shareToken'), link.id);
  await q.removeShare(db(), chatId);
}

/**
 * Deletes links on the server (all, or those of the given chats) and returns how many went.
 * Best effort: chats are being deleted anyway, so an unreachable server leaves that page up.
 */
export async function revokeLinks(chatIds?: string[]) {
  return withBackgroundWork('Updating shared links', () => revokeLinksImpl(chatIds));
}

async function revokeLinksImpl(chatIds?: string[]) {
  const all = await q.listShares(db());
  const links = chatIds ? all.filter((l) => chatIds.includes(l.chatId)) : all;
  if (!links.length) return 0;
  const token = await getSecret('shareToken');
  const ok = await Promise.all(
    links.map((l) =>
      revokeShare(l.base, token, l.id)
        .then(() => q.removeShare(db(), l.chatId))
        .then(() => true)
        .catch(() => false),
    ),
  );
  return ok.filter(Boolean).length;
}

export const countLinks = async () => (await q.listShares(db())).length;
