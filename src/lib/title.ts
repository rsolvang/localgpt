/** Provisional chat title from the first message (or attachment), shown until a generated one arrives. */
export function draftTitle(text: string, attachments: { name: string }[] = []) {
  const t = text.trim().split('\n')[0].replace(/\s+/g, ' ');
  if (t) return t.length > 40 ? t.slice(0, 39).trimEnd() + '…' : t;
  return attachments[0]?.name ?? 'New chat';
}
