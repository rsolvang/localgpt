import { APP_JS, notFoundPage, renderPage } from './render';
import type { Stored, StoredMessage, Upload } from './types';

const MAX_BODY = 60 * 1024 * 1024;
const MAX_IMAGE = 10 * 1024 * 1024;
const MAX_MESSAGES = 2000;
const IMAGE_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const ID = /^[A-Za-z0-9]{16}$/;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } });
const fail = (status: number, error: string) => json({ error }, status);

function newId() {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  // 248 = largest multiple of 62 below 256, so every character is equally likely
  let out = '';
  while (out.length < 16) for (const b of crypto.getRandomValues(new Uint8Array(24))) if (b < 248 && out.length < 16) out += abc[b % 62];
  return out;
}

async function authorized(req: Request, env: Env) {
  const got = new TextEncoder().encode(req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '');
  const want = new TextEncoder().encode(env.SHARE_TOKEN ?? '');
  if (!want.length || got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}

const b64ToBytes = (b64: string) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** Validates an upload and writes its images under i/<id>/<ver>/. Returns the messages that reference them. */
async function storeMessages(env: Env, id: string, ver: string, up: Upload): Promise<StoredMessage[]> {
  if (!Array.isArray(up.messages) || !up.messages.length) throw new Error('No messages');
  if (up.messages.length > MAX_MESSAGES) throw new Error('Too many messages');
  let n = 0;
  const out: StoredMessage[] = [];
  for (const m of up.messages) {
    if (m.role !== 'user' && m.role !== 'assistant') throw new Error('Bad role');
    const images = [];
    for (const img of m.images ?? []) {
      const ext = IMAGE_EXT[img.mime];
      if (!ext || typeof img.data !== 'string') throw new Error('Unsupported image');
      const bytes = b64ToBytes(img.data);
      if (bytes.length > MAX_IMAGE) throw new Error('Image too large');
      const src = `${ver}/${++n}.${ext}`;
      await env.SHARES.put(`i/${id}/${src}`, bytes, { httpMetadata: { contentType: img.mime } });
      images.push({ src, width: num(img.width), height: num(img.height), name: str(img.name, 200) || undefined });
    }
    out.push({
      role: m.role,
      content: str(m.content, 400_000),
      sources: Array.isArray(m.sources) ? m.sources.slice(0, 50).map((s) => ({ title: str(s.title, 300), url: str(s.url, 2000) })) : undefined,
      images: images.length ? images : undefined,
      at: num(m.at),
      files: Array.isArray(m.files) ? m.files.slice(0, 20).map((f) => ({ name: str(f.name, 200), size: num(f.size) })) : undefined,
    });
  }
  return out;
}

async function deletePrefix(env: Env, prefix: string) {
  let cursor: string | undefined;
  do {
    const page = await env.SHARES.list({ prefix, cursor });
    if (page.objects.length) await env.SHARES.delete(page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

const getStored = async (env: Env, id: string) => (await (await env.SHARES.get(`c/${id}.json`))?.json<Stored>()) ?? null;

async function save(req: Request, env: Env, id: string, prev: Stored | null) {
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return fail(413, 'Chat is too large to share');
  let up: Upload;
  try {
    up = await req.json();
  } catch {
    return fail(400, 'Bad JSON');
  }
  const ver = Date.now().toString(36);
  let messages: StoredMessage[];
  try {
    messages = await storeMessages(env, id, ver, up);
  } catch (e) {
    await deletePrefix(env, `i/${id}/${ver}/`);
    return fail(400, (e as Error).message);
  }
  const now = Date.now();
  const stored: Stored = {
    v: 1,
    title: str(up.title, 300) || 'Chat',
    model: str(up.model, 200) || undefined,
    createdAt: num(up.createdAt) ?? now,
    sharedAt: prev?.sharedAt ?? now,
    updatedAt: now,
    ver,
    messages,
  };
  await env.SHARES.put(`c/${id}.json`, JSON.stringify(stored), { httpMetadata: { contentType: 'application/json' } });
  if (prev && prev.ver !== ver) await deletePrefix(env, `i/${id}/${prev.ver}/`);
  return json({ id, url: `${new URL(req.url).origin}/s/${id}` }, prev ? 200 : 201);
}

async function api(req: Request, env: Env, path: string[]) {
  if (!(await authorized(req, env))) return fail(401, 'Wrong share token');
  const [, , id] = path;
  if (!id && req.method === 'POST') return save(req, env, newId(), null);
  if (!id || !ID.test(id)) return fail(404, 'Not found');
  const prev = await getStored(env, id);
  if (req.method === 'PUT') return prev ? save(req, env, id, prev) : fail(404, 'This link was deleted');
  if (req.method === 'DELETE') {
    await env.SHARES.delete(`c/${id}.json`);
    await deletePrefix(env, `i/${id}/`);
    return new Response(null, { status: 204 });
  }
  return fail(405, 'Method not allowed');
}

const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://rsms.me; font-src https://cdn.jsdelivr.net https://rsms.me; img-src 'self' https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
};

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.split('/').filter(Boolean);
    try {
      if (path[0] === 'api' && path[1] === 'shares') return await api(req, env, path);
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405, 'Method not allowed');
      if (url.pathname === '/app.js') return new Response(APP_JS, { headers: { 'content-type': 'text/javascript', 'cache-control': 'public, max-age=3600' } });
      if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain' } });
      if (path[0] === 'i' && path.length === 4 && ID.test(path[1])) {
        const obj = await env.SHARES.get(`i/${path.slice(1).join('/')}`);
        if (!obj) return new Response('Not found', { status: 404 });
        // keys change on every update, so an image under a key never changes
        return new Response(obj.body, {
          headers: { 'content-type': obj.httpMetadata?.contentType ?? 'application/octet-stream', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' },
        });
      }
      if (path[0] === 's' && path.length === 2 && ID.test(path[1])) {
        const chat = await getStored(env, path[1]);
        if (!chat) return new Response(notFoundPage(), { status: 404, headers: PAGE_HEADERS });
        // short, so an update or a revoke shows up quickly
        return new Response(renderPage(chat, `${url.origin}/s/${path[1]}`, `/i/${path[1]}/`), { headers: { ...PAGE_HEADERS, 'cache-control': 'public, max-age=60' } });
      }
      return new Response(notFoundPage(), { status: 404, headers: PAGE_HEADERS });
    } catch (e) {
      console.error(e);
      return fail(500, 'Server error');
    }
  },
};
