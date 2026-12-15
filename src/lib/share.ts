import { linkCitations } from './citations';
import type { Attachment, Message, Source } from './db';
import { timeoutSignal, trimUrl } from './llm';

/** The upload format of server/share (its src/types.ts). Images go inline as base64. */
export interface ShareImage {
  data: string;
  mime: string;
  width?: number;
  height?: number;
  name?: string;
}
export interface ShareMessage {
  role: 'user' | 'assistant';
  content: string;
  sources?: { title: string; url: string }[];
  images?: ShareImage[];
  at?: number;
  files?: { name: string; size?: number }[];
}
export interface ShareUpload {
  title: string;
  model?: string;
  createdAt: number;
  messages: ShareMessage[];
}

/** Finished messages only: nothing queued or still streaming, no empty failed replies. */
export const shareable = (ms: Message[]) =>
  ms.filter((m) => m.status !== 'queued' && m.status !== 'streaming' && (m.content.trim() || m.attachments?.some((a) => a.kind === 'image')));

/** Changes whenever what would be shared changes (a new turn, a regenerated or edited reply). */
export const fingerprint = (ms: Message[]) => {
  const s = shareable(ms);
  let h = 0;
  for (const m of s) for (const ch of m.id + m.content) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return `${s.length}:${(h >>> 0).toString(36)}`;
};

/** `[n]` citations → superscript links straight to the source, as on the phone. */
function citeLinks(md: string, sources: Source[]) {
  return linkCitations(md, sources.length).replace(/\]\(cite:(\d+)\)/g, (m, n) => {
    const url = sources[+n - 1]?.url;
    return url ? `](<${url.replace(/[<>\s]/g, encodeURIComponent)}>)` : m;
  });
}

const images = (m: Message) => (m.attachments ?? []).filter((a) => a.kind === 'image');

/**
 * Message text and placement for the share page. Document contents, thinking and tool calls stay on the phone:
 * only a user message's file names go out. `toImage` loads an image attachment (null skips it).
 */
export async function buildMessages(ms: Message[], toImage: (a: Attachment) => Promise<ShareImage | null>): Promise<ShareMessage[]> {
  const out: ShareMessage[] = [];
  for (const m of shareable(ms)) {
    const imgs = (await Promise.all(images(m).map(toImage))).filter((x): x is ShareImage => !!x);
    if (m.role === 'user') {
      const files = (m.attachments ?? []).filter((a) => a.kind === 'document').map((a) => ({ name: a.name, size: a.size }));
      out.push({ role: 'user', content: m.content, images: imgs.length ? imgs : undefined, files: files.length ? files : undefined });
      continue;
    }
    const sources = m.sources ?? [];
    // images sit where they happened in the reply, as in AssistantMessage
    const at = images(m)[0]?.meta?.at ?? m.content.length;
    const before = citeLinks(m.content.slice(0, at).trimEnd(), sources);
    const after = citeLinks(m.content.slice(at).trimStart(), sources);
    out.push({
      role: 'assistant',
      content: after ? `${before}\n\n${after}` : before,
      at: imgs.length ? before.length : undefined,
      images: imgs.length ? imgs : undefined,
      sources: sources.length ? sources.map((s) => ({ title: s.title, url: s.url })) : undefined,
    });
  }
  return out;
}

async function call(base: string, token: string, method: string, path: string, body?: ShareUpload) {
  let r: Response;
  try {
    r = await fetch(`${trimUrl(base)}${path}`, {
      method,
      signal: timeoutSignal(60000),
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("Can't reach the share server");
  }
  if (r.status === 401) throw new Error('The share token is wrong. Check Settings → Sharing');
  if (r.status === 413) throw new Error('This chat is too large to share');
  if (!r.ok && !(method === 'DELETE' && r.status === 404)) {
    const detail = await r
      .json()
      .then((j) => String(j?.error ?? ''))
      .catch(() => '');
    throw Object.assign(new Error(detail || `Share server error (HTTP ${r.status})`), { status: r.status });
  }
  return r.status === 204 ? null : ((await r.json()) as { id: string; url: string });
}

export const createShare = (base: string, token: string, up: ShareUpload) => call(base, token, 'POST', '/api/shares', up) as Promise<{ id: string; url: string }>;
export const updateShare = (base: string, token: string, id: string, up: ShareUpload) =>
  call(base, token, 'PUT', `/api/shares/${id}`, up) as Promise<{ id: string; url: string }>;
/** Checks the server and the token: deleting a link that doesn't exist only needs a valid token. */
export const checkShareServer = (base: string, token: string) => call(base, token, 'DELETE', '/api/shares/0000000000000000').then(() => {});
export const revokeShare = (base: string, token: string, id: string) => call(base, token, 'DELETE', `/api/shares/${id}`).then(() => {});
