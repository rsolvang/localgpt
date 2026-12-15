/** Text shared from another app, tidied for the composer. Browsers/YouTube/X share "Title\nhttps://…" or a bare URL:
 *  end it on a fresh line so the question typed next doesn't glue onto the link and break it. */
export function sharedText(raw: string): string {
  const t = raw.trim();
  return /https?:\/\/\S+$/i.test(t) ? `${t}\n\n` : t;
}
