import type { CodeRun } from './code';
import { newId } from './ids';

export type Role = 'user' | 'assistant';
/** queued: a user message sent while offline, waiting to go out */
export type MsgStatus = 'done' | 'streaming' | 'error' | 'stopped' | 'queued';
export interface Source {
  title: string;
  url: string;
  snippet: string;
}
/** One tool call as the model made it, and what came back. result is undefined only while it is still running. */
export interface ToolCall {
  id: string;
  name: string;
  args: string;
  result?: string;
  /** the tool failed (the model was told) */
  error?: boolean;
  /** how long it took */
  ms?: number;
  /** code: a run_code call's run, for the chat to show */
  code?: CodeRun;
}
export interface ToolRound {
  calls: (ToolCall & { result: string })[];
}
export interface Attachment {
  id: string;
  messageId: string;
  kind: 'image' | 'document';
  name: string;
  mime: string;
  size: number;
  uri: string;
  width?: number;
  height?: number;
  text?: string;
  /**
   * prompt/at: for generated images, the prompt they were made from and where in the reply text they appeared.
   * browse: marks the final screenshot of a browser task, with what was done.
   */
  meta?: {
    pages?: number;
    truncated?: boolean;
    scanned?: boolean;
    includedPages?: number;
    prompt?: string;
    at?: number;
    /** base/id: the agent and run, so the user can reopen the page it left */
    browse?: { task: string; url?: string; status: string; answer?: string; steps: string[]; base?: string; id?: string };
    /** made by run_code: a chart it displayed, or a file it wrote (its path in the sandbox) */
    code?: { chart?: boolean; file?: string };
  };
}
export interface Message {
  id: string;
  chatId: string;
  role: Role;
  content: string;
  reasoning?: string;
  rounds?: ToolRound[];
  sources?: Source[];
  status: MsgStatus;
  error?: string;
  createdAt: number;
  /** tool: on a user message, the tool the user asked for explicitly (kept so a retry asks for it again) */
  meta?: { tps?: number; thinkMs?: number; searchQuery?: string; errorKind?: string; tool?: 'image'; contextOnly?: boolean };
  attachments?: Attachment[];
}
export interface Chat {
  id: string;
  folderId: string | null;
  title: string;
  model?: string;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}
export interface Folder {
  id: string;
  name: string;
  sort: number;
  createdAt: number;
}
/** A chat's public link. `base` is the share server it lives on; `fingerprint` is what was shared, to tell when it's out of date. */
export interface ShareLink {
  chatId: string;
  id: string;
  url: string;
  base: string;
  fingerprint: string;
  sharedAt: number;
  updatedAt: number;
}
/** `snippet` wraps matches in \u0001…\u0002. `messageId` is null for a title match. */
export interface SearchHit {
  chatId: string;
  chatTitle: string;
  messageId: string | null;
  snippet: string;
}
export type DB = {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, ...p: any[]): Promise<{ changes: number }>;
  getAllAsync<T>(sql: string, ...p: any[]): Promise<T[]>;
  getFirstAsync<T>(sql: string, ...p: any[]): Promise<T | null>;
};

const V1 = `
CREATE TABLE IF NOT EXISTS folders(id TEXT PRIMARY KEY, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT 'New chat', model TEXT, pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', reasoning TEXT, rounds TEXT, sources TEXT,
  status TEXT NOT NULL DEFAULT 'done', error TEXT, created_at INTEGER NOT NULL, meta TEXT);
CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, created_at);
CREATE TABLE IF NOT EXISTS attachments(id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, uri TEXT NOT NULL,
  width INTEGER, height INTEGER, text TEXT, meta TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(content, content='messages', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content); END;
CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content); END;
CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE OF content ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content);
  INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content); END;`;

export async function migrate(db: DB) {
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const v = (await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version'))?.user_version ?? 0;
  if (v < 1) {
    await db.execAsync(V1);
    await db.execAsync('PRAGMA user_version = 1');
  }
  if (v < 2) {
    // long-term memories about the user (src/lib/memories.ts)
    await db.execAsync(`CREATE TABLE IF NOT EXISTS memories(id TEXT PRIMARY KEY, text TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL)`);
    await db.execAsync('PRAGMA user_version = 2');
  }
  if (v < 3) {
    // public links to chat snapshots on the share server (src/lib/share.ts)
    await db.execAsync(`CREATE TABLE IF NOT EXISTS shares(chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE, id TEXT NOT NULL,
  url TEXT NOT NULL, base TEXT NOT NULL, fingerprint TEXT NOT NULL, shared_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    await db.execAsync('PRAGMA user_version = 3');
  }
  if (v < 4) {
    // Captured transcripts/documents must be available to later conversations, including
    // files that were saved before Context mode existed. Triggers keep edits/deletes in sync.
    await db.execAsync(`BEGIN;
CREATE VIRTUAL TABLE IF NOT EXISTS attachments_fts USING fts5(name, text, content='attachments', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS attachments_ai AFTER INSERT ON attachments BEGIN
  INSERT INTO attachments_fts(rowid, name, text) VALUES(new.rowid, new.name, new.text); END;
CREATE TRIGGER IF NOT EXISTS attachments_ad AFTER DELETE ON attachments BEGIN
  INSERT INTO attachments_fts(attachments_fts, rowid, name, text) VALUES('delete', old.rowid, old.name, old.text); END;
CREATE TRIGGER IF NOT EXISTS attachments_au AFTER UPDATE OF name, text ON attachments BEGIN
  INSERT INTO attachments_fts(attachments_fts, rowid, name, text) VALUES('delete', old.rowid, old.name, old.text);
  INSERT INTO attachments_fts(rowid, name, text) VALUES(new.rowid, new.name, new.text); END;
INSERT INTO attachments_fts(attachments_fts) VALUES('rebuild');
PRAGMA user_version = 4;
COMMIT;`);
  }
  if (v < 5) {
    await db.execAsync(`BEGIN;
CREATE TABLE IF NOT EXISTS recall_sources(key TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE, complete INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS recall_chunks(id TEXT PRIMARY KEY, source_key TEXT NOT NULL REFERENCES recall_sources(key) ON DELETE CASCADE,
  position INTEGER NOT NULL, text TEXT NOT NULL, embedding TEXT, embedding_key TEXT);
CREATE INDEX IF NOT EXISTS recall_chunks_source ON recall_chunks(source_key);
CREATE INDEX IF NOT EXISTS recall_sources_message ON recall_sources(message_id);
CREATE VIRTUAL TABLE IF NOT EXISTS recall_fts USING fts5(text, content='recall_chunks', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS recall_chunks_ai AFTER INSERT ON recall_chunks BEGIN
  INSERT INTO recall_fts(rowid, text) VALUES(new.rowid, new.text); END;
CREATE TRIGGER IF NOT EXISTS recall_chunks_ad AFTER DELETE ON recall_chunks BEGIN
  INSERT INTO recall_fts(recall_fts, rowid, text) VALUES('delete', old.rowid, old.text); END;
CREATE TRIGGER IF NOT EXISTS recall_message_changed AFTER UPDATE OF content, status, role ON messages
  WHEN old.content IS NOT new.content OR old.status IS NOT new.status OR old.role IS NOT new.role BEGIN
  DELETE FROM recall_sources WHERE message_id = new.id; END;
CREATE TRIGGER IF NOT EXISTS recall_attachment_changed AFTER UPDATE OF text, name, message_id ON attachments BEGIN
  DELETE FROM recall_sources WHERE key = 'a:' || old.id; END;
CREATE TRIGGER IF NOT EXISTS recall_attachment_deleted AFTER DELETE ON attachments BEGIN
  DELETE FROM recall_sources WHERE key = 'a:' || old.id; END;
PRAGMA user_version = 5;
COMMIT;`);
  }
}

const parse = (s: string | null) => (s ? JSON.parse(s) : undefined);
const json = (o: unknown) => (o === undefined || o === null ? null : JSON.stringify(o));

const rowToChat = (r: any): Chat => ({
  id: r.id,
  folderId: r.folder_id ?? null,
  title: r.title,
  model: r.model ?? undefined,
  pinned: !!r.pinned,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const rowToMsg = (r: any): Message => ({
  id: r.id,
  chatId: r.chat_id,
  role: r.role,
  content: r.content,
  reasoning: r.reasoning ?? undefined,
  rounds: parse(r.rounds),
  sources: parse(r.sources),
  status: r.status,
  error: r.error ?? undefined,
  createdAt: r.created_at,
  meta: parse(r.meta),
});

// ── chats ──
export const listChats = async (db: DB) => (await db.getAllAsync<any>('SELECT * FROM chats ORDER BY updated_at DESC')).map(rowToChat);

export const getChat = async (db: DB, id: string) => {
  const r = await db.getFirstAsync<any>('SELECT * FROM chats WHERE id=?', id);
  return r ? rowToChat(r) : null;
};

export async function createChat(db: DB, o: { id?: string; title?: string; model?: string | null; folderId?: string | null }) {
  const now = Date.now();
  const c: Chat = {
    id: o.id ?? newId(),
    folderId: o.folderId ?? null,
    title: o.title ?? 'New chat',
    model: o.model ?? undefined,
    pinned: false,
    createdAt: now,
    updatedAt: now,
  };
  await db.runAsync(
    'INSERT INTO chats(id,folder_id,title,model,pinned,created_at,updated_at) VALUES (?,?,?,?,0,?,?)',
    c.id,
    c.folderId,
    c.title,
    c.model ?? null,
    now,
    now,
  );
  return c;
}

export async function updateChat(db: DB, id: string, p: Partial<Pick<Chat, 'title' | 'folderId' | 'pinned' | 'model'>>) {
  const cols: [string, unknown][] = [];
  if (p.title !== undefined) cols.push(['title', p.title]);
  if (p.folderId !== undefined) cols.push(['folder_id', p.folderId]);
  if (p.pinned !== undefined) cols.push(['pinned', p.pinned ? 1 : 0]);
  if (p.model !== undefined) cols.push(['model', p.model]);
  if (!cols.length) return;
  await db.runAsync(`UPDATE chats SET ${cols.map(([k]) => `${k}=?`).join(',')} WHERE id=?`, ...cols.map(([, v]) => v), id);
}

export const deleteChat = (db: DB, id: string) => db.runAsync('DELETE FROM chats WHERE id=?', id);

export const attachmentUris = async (db: DB, chatId: string) =>
  (await db.getAllAsync<{ uri: string }>('SELECT a.uri FROM attachments a JOIN messages m ON m.id=a.message_id WHERE m.chat_id=?', chatId)).map((r) => r.uri);

// ── folders ──
export const listFolders = async (db: DB): Promise<Folder[]> =>
  (await db.getAllAsync<any>('SELECT * FROM folders ORDER BY sort, created_at')).map((r) => ({
    id: r.id,
    name: r.name,
    sort: r.sort,
    createdAt: r.created_at,
  }));

export async function createFolder(db: DB, name: string): Promise<Folder> {
  const max = (await db.getFirstAsync<{ m: number | null }>('SELECT MAX(sort) AS m FROM folders'))?.m ?? -1;
  const f = { id: newId(), name, sort: max + 1, createdAt: Date.now() };
  await db.runAsync('INSERT INTO folders(id,name,sort,created_at) VALUES (?,?,?,?)', f.id, f.name, f.sort, f.createdAt);
  return f;
}
export const renameFolder = (db: DB, id: string, name: string) => db.runAsync('UPDATE folders SET name=? WHERE id=?', name, id);
export const deleteFolder = (db: DB, id: string) => db.runAsync('DELETE FROM folders WHERE id=?', id);

// ── messages ──
export async function listMessages(db: DB, chatId: string): Promise<Message[]> {
  const rows = (await db.getAllAsync<any>('SELECT * FROM messages WHERE chat_id=? ORDER BY created_at, rowid', chatId)).map(rowToMsg);
  const atts = await db.getAllAsync<any>('SELECT a.* FROM attachments a JOIN messages m ON m.id=a.message_id WHERE m.chat_id=? ORDER BY a.rowid', chatId);
  const by = new Map<string, Attachment[]>();
  for (const a of atts) {
    const list = by.get(a.message_id) ?? [];
    list.push({
      id: a.id,
      messageId: a.message_id,
      kind: a.kind,
      name: a.name,
      mime: a.mime,
      size: a.size,
      uri: a.uri,
      width: a.width ?? undefined,
      height: a.height ?? undefined,
      text: a.text ?? undefined,
      meta: parse(a.meta),
    });
    by.set(a.message_id, list);
  }
  return rows.map((m) => ({ ...m, attachments: by.get(m.id) }));
}

export async function insertMessage(db: DB, m: Message) {
  await db.runAsync(
    'INSERT INTO messages(id,chat_id,role,content,reasoning,rounds,sources,status,error,created_at,meta) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    m.id,
    m.chatId,
    m.role,
    m.content,
    m.reasoning ?? null,
    json(m.rounds),
    json(m.sources),
    m.status,
    m.error ?? null,
    m.createdAt,
    json(m.meta),
  );
  await db.runAsync('UPDATE chats SET updated_at=? WHERE id=?', Date.now(), m.chatId);
}

const MSG_COLS = ['content', 'reasoning', 'rounds', 'sources', 'status', 'error', 'meta'] as const;
const JSON_COLS = new Set(['rounds', 'sources', 'meta']);
export async function updateMessage(db: DB, id: string, p: Partial<Message>) {
  const keys = MSG_COLS.filter((k) => k in p);
  if (!keys.length) return;
  const vals = keys.map((k) => (JSON_COLS.has(k) ? json((p as any)[k]) : ((p as any)[k] ?? null)));
  await db.runAsync(`UPDATE messages SET ${keys.map((k) => `${k}=?`).join(',')} WHERE id=?`, ...vals, id);
}

export const deleteMessage = (db: DB, id: string) => db.runAsync('DELETE FROM messages WHERE id=?', id);
export const deleteMessagesFrom = (db: DB, chatId: string, fromCreatedAt: number) =>
  db.runAsync('DELETE FROM messages WHERE chat_id=? AND created_at>=?', chatId, fromCreatedAt);
export const queuedChatIds = async (db: DB) =>
  (await db.getAllAsync<{ chat_id: string }>(`SELECT DISTINCT chat_id FROM messages WHERE status='queued'`)).map((r) => r.chat_id);
export const unqueueMessages = (db: DB, chatId: string) => db.runAsync(`UPDATE messages SET status='done' WHERE chat_id=? AND status='queued'`, chatId);
export const recoverInterrupted = (db: DB) => db.runAsync(`UPDATE messages SET status='stopped' WHERE status='streaming'`);

export async function insertAttachment(db: DB, a: Attachment) {
  await db.runAsync(
    'INSERT INTO attachments(id,message_id,kind,name,mime,size,uri,width,height,text,meta) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    a.id,
    a.messageId,
    a.kind,
    a.name,
    a.mime,
    a.size,
    a.uri,
    a.width ?? null,
    a.height ?? null,
    a.text ?? null,
    json(a.meta),
  );
}

// ── shares ──
const rowToShare = (r: any): ShareLink => ({
  chatId: r.chat_id,
  id: r.id,
  url: r.url,
  base: r.base,
  fingerprint: r.fingerprint,
  sharedAt: r.shared_at,
  updatedAt: r.updated_at,
});
export async function getShare(db: DB, chatId: string): Promise<ShareLink | null> {
  const r = await db.getFirstAsync<any>('SELECT * FROM shares WHERE chat_id=?', chatId);
  return r ? rowToShare(r) : null;
}
export const listShares = async (db: DB) => (await db.getAllAsync<any>('SELECT * FROM shares')).map(rowToShare);
export const saveShare = (db: DB, s: ShareLink) =>
  db.runAsync(
    `INSERT INTO shares(chat_id,id,url,base,fingerprint,shared_at,updated_at) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(chat_id) DO UPDATE SET id=excluded.id, url=excluded.url, base=excluded.base, fingerprint=excluded.fingerprint, updated_at=excluded.updated_at`,
    s.chatId,
    s.id,
    s.url,
    s.base,
    s.fingerprint,
    s.sharedAt,
    s.updatedAt,
  );
export const removeShare = (db: DB, chatId: string) => db.runAsync('DELETE FROM shares WHERE chat_id=?', chatId);

// ── search ──
/** User text → safe FTS5 query: alphanumeric tokens, each a quoted prefix match. */
export function ftsQuery(input: string) {
  const toks = input.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return toks
    .slice(0, 8)
    .map((t) => `"${t}"*`)
    .join(' ');
}

export async function search(db: DB, input: string, limit = 30): Promise<SearchHit[]> {
  const fq = ftsQuery(input);
  if (!fq) return [];
  const like = `%${input.trim().replace(/[%_\\]/g, '')}%`;
  const titles = await db.getAllAsync<any>('SELECT id, title FROM chats WHERE title LIKE ? ORDER BY updated_at DESC LIMIT 10', like);
  const msgs = await db.getAllAsync<any>(
    `SELECT m.id AS mid, c.id AS cid, c.title AS title, snippet(messages_fts, 0, char(1), char(2), '…', 12) AS snip
     FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid JOIN chats c ON c.id = m.chat_id
     WHERE messages_fts MATCH ? ORDER BY bm25(messages_fts), c.updated_at DESC LIMIT ?`,
    fq,
    limit,
  );
  return [
    ...titles.map((t) => ({ chatId: t.id, chatTitle: t.title, messageId: null, snippet: '' })),
    ...msgs.map((m) => ({ chatId: m.cid, chatTitle: m.title, messageId: m.mid, snippet: m.snip })),
  ];
}

// ── settings ──
export const getSetting = async (db: DB, key: string) =>
  (await db.getFirstAsync<{ value: string }>('SELECT value FROM settings WHERE key=?', key))?.value ?? null;
export const setSetting = (db: DB, key: string, value: string) =>
  db.runAsync('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, value);
