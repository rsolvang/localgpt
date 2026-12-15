import { runTurn } from '../src/lib/agent';
import * as q from '../src/lib/db';
import { formatPastChats, PAST_CHATS_TOOL, parsePastChatSpeaker, searchPastChats } from '../src/lib/pastChats';
import { memoryDb } from './fakes/sqlite';

let db: q.DB;
let n = 0;
const say = (chatId: string, content: string, role: q.Role = 'user') =>
  q.insertMessage(db, { id: 'm' + n++, chatId, role, content, status: 'done', createdAt: new Date(2026, 2, 3, 12).getTime() + n });

beforeEach(async () => {
  db = memoryDb();
  await q.migrate(db);
  await q.createChat(db, { id: 'paris', title: 'Paris trip' });
  await q.createChat(db, { id: 'now', title: 'Current' });
  await say('paris', 'Book the Hotel Lutetia near Saint-Germain');
  await say('paris', 'The Lutetia is a classic choice with a spa.', 'assistant');
  await say('now', 'remember that hotel from my trip?');
});

test('finds matches in other chats, excluding the current one', async () => {
  const hits = await searchPastChats(db, 'hotel', 'now');
  expect(hits.map((h) => h.chatId)).toEqual(['paris']);
  expect(hits[0]).toMatchObject({ chatTitle: 'Paris trip', role: 'user' });
  expect(hits[0].snippet).toContain('Hotel Lutetia');
  expect((await searchPastChats(db, 'hotel', null)).map((h) => h.chatId)).toContain('now');
});

test('falls back to any keyword when all keywords match nothing', async () => {
  const hits = await searchPastChats(db, 'lutetia submarine', 'now');
  expect(hits).toHaveLength(2);
  expect(await searchPastChats(db, 'submarine', 'now')).toEqual([]);
});

test('survives fts syntax and empty queries', async () => {
  for (const s of ['', '"', 'a*', '-x', 'AND', 'col:val', 'NEAR(', '%_']) await expect(searchPastChats(db, s, 'now')).resolves.toBeDefined();
});

test('can retrieve only user statements, including in the any-keyword fallback', async () => {
  const hits = await searchPastChats(db, 'lutetia submarine', 'now', 8, 'user');
  expect(hits).toHaveLength(1);
  expect(hits[0].role).toBe('user');
  const assistant = await searchPastChats(db, 'lutetia', 'now', 8, 'assistant');
  expect(assistant).toHaveLength(1);
  expect(assistant[0].role).toBe('assistant');
});

test('unfinished or failed replies are not recalled as established context', async () => {
  for (const status of ['streaming', 'error', 'stopped', 'queued'] as const) {
    await q.insertMessage(db, { id: 'unfinished-' + status, chatId: 'paris', role: 'assistant', content: 'Submarine hotel suggestion', status, createdAt: Date.now() });
  }
  expect(await searchPastChats(db, 'submarine', 'now')).toEqual([]);
});

test('speaker parser handles unsupported or malformed arguments', () => {
  expect(parsePastChatSpeaker('{"speaker":"user"}')).toBe('user');
  expect(parsePastChatSpeaker('{"speaker":"assistant"}')).toBe('assistant');
  for (const args of ['{}', '{"speaker":"system"}', '{"query":"hotel"']) expect(parsePastChatSpeaker(args)).toBe('all');
});

test('recalls an uploaded walk transcript saved without a message or assistant reply', async () => {
  await q.insertMessage(db, { id: 'walk', chatId: 'paris', role: 'user', content: '', status: 'done', createdAt: 1, meta: { contextOnly: true } });
  await q.insertAttachment(db, { id: 'transcript', messageId: 'walk', kind: 'document', name: 'walk.txt', mime: 'text/plain', size: 100, uri: 'file:///walk.txt', text: 'My lighthouse project needs a new designer.' });
  const hits = await searchPastChats(db, 'lighthouse', 'now', 8, 'user');
  expect(hits).toHaveLength(1);
  expect(hits[0].snippet).toContain('lighthouse project');
  expect(await searchPastChats(db, 'lighthouse', 'paris')).toEqual([]);
  expect(await searchPastChats(db, 'lighthouse', 'now', 8, 'assistant')).toEqual([]);
  await q.deleteChat(db, 'paris');
  expect(await searchPastChats(db, 'lighthouse', 'now')).toEqual([]);
});

test('attachment index follows edits, respects message status, and identifies the source file', async () => {
  await q.insertMessage(db, { id: 'walk', chatId: 'paris', role: 'user', content: '', status: 'queued', createdAt: 1 });
  await q.insertAttachment(db, { id: 'transcript', messageId: 'walk', kind: 'document', name: 'walk.txt', mime: 'text/plain', size: 100, uri: 'file:///walk.txt', text: 'lighthouse project' });
  expect(await searchPastChats(db, 'lighthouse', 'now')).toEqual([]);
  await q.updateMessage(db, 'walk', { status: 'done' });
  expect(formatPastChats('lighthouse', await searchPastChats(db, 'lighthouse', 'now'))).toContain('attachment: walk.txt');
  await db.runAsync('UPDATE attachments SET text = ? WHERE id = ?', 'observatory project', 'transcript');
  expect(await searchPastChats(db, 'lighthouse', 'now')).toEqual([]);
  expect(await searchPastChats(db, 'observatory missing', 'now', 8, 'user')).toHaveLength(1);
});

test('migration backfills documents already stored before attachment search existed', async () => {
  await db.execAsync('DROP TRIGGER attachments_ai; DROP TRIGGER attachments_au; DROP TRIGGER attachments_ad; DROP TABLE attachments_fts; PRAGMA user_version = 3;');
  await q.insertMessage(db, { id: 'old', chatId: 'paris', role: 'user', content: '', status: 'done', createdAt: 1 });
  await q.insertAttachment(db, { id: 'old-doc', messageId: 'old', kind: 'document', name: 'old.txt', mime: 'text/plain', size: 20, uri: 'file:///old.txt', text: 'observatory project' });
  await q.migrate(db);
  await q.migrate(db);
  expect(await searchPastChats(db, 'observatory', 'now')).toHaveLength(1);
});

test('formats hits with title, chat id, date and speaker', async () => {
  const out = formatPastChats('lutetia', await searchPastChats(db, 'lutetia', 'now'));
  expect(out).toMatch(/^- "Paris trip" \(chat:paris, Mar 3, 2026, user said\): .*Lutetia/m);
  expect(out).toContain('you said');
  expect(formatPastChats('x', [])).toBe('No past chats match "x".');
});

test('agent offers and dispatches search_past_chats', async () => {
  const seen: any[] = [];
  let i = 0;
  const rounds: any[][] = [
    [{ type: 'tool_calls', calls: [{ id: 'p', type: 'function', function: { name: 'search_past_chats', arguments: '{"query":"hotel","speaker":"user"}' } }] }, { type: 'done' }],
    [{ type: 'content', text: 'You picked the Lutetia.' }, { type: 'done' }],
  ];
  const stream = async function* (msgs: any, tools: any) {
    seen.push({ msgs: [...msgs], tools });
    yield* rounds[i++];
  };
  const pastChats = jest.fn(async (query: string, speaker: 'user' | 'assistant' | 'all') => formatPastChats(query, await searchPastChats(db, query, 'now', 8, speaker)));
  const r = await runTurn({ messages: [], deps: { stream, search: null, pastChats }, signal: new AbortController().signal, onUpdate: () => {} });
  expect(seen[0].tools).toEqual([PAST_CHATS_TOOL]);
  expect(pastChats).toHaveBeenCalledWith('hotel', 'user');
  expect(r.rounds[0].calls[0].result).toContain('chat:paris');
  expect(r).toMatchObject({ status: 'done', content: 'You picked the Lutetia.' });
});
