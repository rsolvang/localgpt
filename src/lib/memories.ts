import { memoryPrompt } from './context';
import type { DB } from './db';
import { newId } from './ids';
import { timeoutSignal, type ToolDef, trimUrl } from './llm';
import { authFetch } from './auth';

/** A durable fact about the user, injected into every chat's system prompt. Table created by migrate() (v2). */
export interface Memory {
  id: string;
  text: string;
  createdAt: number;
  updatedAt: number;
  /** chat it was learned in; null when added by hand */
  chatId: string | null;
}

const rowToMemory = (r: any): Memory => ({ id: r.id, text: r.text, createdAt: r.created_at, updatedAt: r.updated_at, chatId: r.chat_id ?? null });

export const listMemories = async (db: DB) => (await db.getAllAsync<any>('SELECT * FROM memories ORDER BY created_at, rowid')).map(rowToMemory);

export async function addMemory(db: DB, text: string, chatId: string | null = null): Promise<Memory> {
  const now = Date.now();
  const m: Memory = { id: newId(), text: text.trim(), createdAt: now, updatedAt: now, chatId };
  await db.runAsync('INSERT INTO memories(id,text,created_at,updated_at,chat_id) VALUES (?,?,?,?,?)', m.id, m.text, now, now, chatId);
  return m;
}
export const updateMemory = (db: DB, id: string, text: string) => db.runAsync('UPDATE memories SET text=?, updated_at=? WHERE id=?', text.trim(), Date.now(), id);
export const deleteMemory = (db: DB, id: string) => db.runAsync('DELETE FROM memories WHERE id=?', id);
export const clearMemories = (db: DB) => db.runAsync('DELETE FROM memories');

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const isDup = (text: string, existing: { text: string }[]) => existing.some((m) => norm(m.text) === norm(text));

/** Adds `text` unless an equivalent memory exists. Returns the new memory, or null for a duplicate/empty one. */
export async function rememberOnce(db: DB, text: string, chatId: string | null = null) {
  const t = text.trim();
  if (!t || isDup(t, await listMemories(db))) return null;
  return addMemory(db, t, chatId);
}

export type Extraction = { add: string[]; update: { n: number; text: string }[] };

const clean = (s: unknown) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ') : '');
const usable = (s: string) => s.length >= 3 && s.length <= 300;

/**
 * Parses the extractor's reply, tolerating think blocks, code fences and prose around the JSON.
 * `update[].n` is the 1-based number of an existing memory as listed in the prompt.
 */
export function parseExtraction(raw: string): Extraction {
  const s = raw.replace(/<think>[\s\S]*?<\/think>/g, '');
  const start = s.search(/[[{]/);
  const end = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
  let j: any;
  try {
    j = start >= 0 && end > start ? JSON.parse(s.slice(start, end + 1)) : null;
  } catch {
    return { add: [], update: [] };
  }
  if (Array.isArray(j)) j = { add: j };
  const add = (Array.isArray(j?.add) ? j.add : []).map(clean).filter(usable);
  const update = (Array.isArray(j?.update) ? j.update : [])
    .map((u: any) => ({ n: Number(u?.n), text: clean(u?.text) }))
    .filter((u: { n: number; text: string }) => Number.isInteger(u.n) && u.n > 0 && usable(u.text));
  return { add, update };
}

const EXTRACT_PROMPT = `You maintain a short list of long-term memories about the user, used to personalize future conversations.
Read the latest exchange and decide whether it reveals anything durable and generally useful about the user: preferences, background, job, location, family, skills, tools they use, ongoing projects or goals.
Do NOT save: trivia, facts about the world, details of a one-off task or question, anything the assistant said, or things already in the list.
Write each memory as one short third-person sentence, e.g. "Prefers metric units." or "Is building a React Native app called localGPT."
If an existing memory is now outdated or should be refined, update it by its number instead of adding a new one.
Reply with JSON only: {"add": ["..."], "update": [{"n": 2, "text": "..."}]}. Most exchanges reveal nothing: then reply {"add": [], "update": []}.`;

/** Asks the model which memories to add or update after one exchange. Throws on network/HTTP errors. */
export async function extractMemories(baseUrl: string, model: string | null | undefined, user: string, reply: string, existing: Memory[]): Promise<Extraction> {
  if (!baseUrl.trim()) return { add: [], update: [] };
  const list = existing.length ? existing.map((m, i) => `${i + 1}. ${m.text}`).join('\n') : '(none)';
  const r = await authFetch(`${trimUrl(baseUrl)}/v1/chat/completions`, {
    method: 'POST',
    signal: timeoutSignal(60000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: model ?? undefined,
      max_tokens: 300,
      temperature: 0.2,
      chat_template_kwargs: { enable_thinking: false },
      messages: [
        { role: 'system', content: EXTRACT_PROMPT },
        { role: 'user', content: `Existing memories:\n${list}\n\nLatest exchange:\nUser: ${user.slice(0, 3000)}\n\nAssistant: ${reply.slice(0, 1500)}` },
      ],
    }),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  return parseExtraction(j.choices?.[0]?.message?.content ?? '');
}

/** Applies an extraction against `existing` (the list the model saw), skipping duplicates. Returns how many changed. */
export async function applyExtraction(db: DB, x: Extraction, existing: Memory[], chatId: string | null) {
  let n = 0;
  for (const u of x.update) {
    const m = existing[u.n - 1];
    if (!m || norm(m.text) === norm(u.text)) continue;
    await updateMemory(db, m.id, u.text);
    n++;
  }
  for (const t of x.add) if (!isDup(t, existing) && (await rememberOnce(db, t, chatId))) n++;
  return n;
}

/** Explicit "remember that I…" — offered to the model alongside web_search/generate_image. */
export const MEMORY_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'remember',
    description:
      'Save a durable fact about the user to long-term memory (preferences, background, ongoing projects). Call it when the user asks you to remember something, or states a lasting preference.',
    parameters: {
      type: 'object',
      properties: { fact: { type: 'string', description: 'One short third-person sentence, e.g. "Is vegetarian."' } },
      required: ['fact'],
    },
  },
};

/** Best-effort fact from tool arguments (local models often emit truncated JSON). */
export function parseRememberArgs(args: string) {
  try {
    const j = JSON.parse(args);
    if (typeof j.fact === 'string') return j.fact.trim();
  } catch {}
  return (args.match(/"fact"\s*:\s*"([^"]*)/)?.[1] ?? '').trim();
}

/** The memory section of the system prompt, from what is saved now. */
export const memorySection = async (db: DB) => memoryPrompt((await listMemories(db)).map((m) => m.text));

/** Backs the remember tool: saves `fact` and returns the tool result for the model. */
export const rememberFact = async (db: DB, fact: string, chatId: string) => ((await rememberOnce(db, fact, chatId)) ? 'Saved to memory.' : 'Already in memory.');

/** Background step after a reply: learns durable facts from the exchange. Never throws; returns how many memories changed. */
export async function learnFromExchange(db: DB, o: { baseUrl: string; model: string | null | undefined; chatId: string; user: string; reply: string }) {
  try {
    if (!o.user.trim()) return 0;
    const existing = await listMemories(db);
    const x = await extractMemories(o.baseUrl, o.model, o.user, o.reply, existing);
    return await applyExtraction(db, x, existing, o.chatId);
  } catch {
    return 0;
  }
}
