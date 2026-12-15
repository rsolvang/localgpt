import { Directory, File, Paths } from 'expo-file-system';
import type { Draft } from './attachments';
import type { Attachment } from './db';

const root = () => new Directory(Paths.document, 'private-attachments');
export function clearPrivateFiles(chatId?: string) {
  try { const dir = chatId ? new Directory(root(), chatId.replace(/[^a-zA-Z0-9_-]/g, '_')) : root(); if (dir.exists) dir.delete(); } catch {}
}

/** Keep private tool output out of the normal attachment directory and removable without decrypting history. */
export function privateFile(chatId: string, attachment: Attachment, valid: () => boolean): Attachment {
  const source = new File(attachment.uri);
  if (!valid()) { try { source.delete(); } catch {} throw new Error('Private chat closed'); }
  const dir = new Directory(root(), chatId.replace(/[^a-zA-Z0-9_-]/g, '_'));
  if (!dir.exists) dir.create({ intermediates: true });
  if (source.uri.startsWith(dir.uri.replace(/\/+$/, '') + '/')) return attachment;
  const ext = attachment.uri.match(/\.[a-zA-Z0-9]{1,8}$/)?.[0] ?? '.bin';
  const dest = new File(dir, attachment.id.replace(/[^a-zA-Z0-9_-]/g, '_') + ext);
  source.copy(dest);
  if (!valid()) { try { dest.delete(); source.delete(); } catch {} throw new Error('Private chat closed'); }
  source.delete();
  return { ...attachment, uri: dest.uri };
}

/** Drafts are copied, not moved, so a failed save can retry the unchanged composer input. */
export function privateDrafts(chatId: string, drafts: Draft[]): Draft[] {
  const dir = new Directory(root(), chatId.replace(/[^a-zA-Z0-9_-]/g, '_'));
  if (!dir.exists) dir.create({ intermediates: true });
  const copy = (d: Draft): Draft => {
    const ext = d.uri.match(/\.[a-zA-Z0-9]{1,8}$/)?.[0] ?? '.bin';
    const dest = new File(dir, d.id.replace(/[^a-zA-Z0-9_-]/g, '_') + ext);
    if (dest.exists) dest.delete();
    new File(d.uri).copy(dest);
    return { ...d, uri: dest.uri, extraImages: d.extraImages?.map(copy) };
  };
  return drafts.map(copy);
}
