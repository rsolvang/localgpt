import { runTurn } from '../src/lib/agent';
import * as q from '../src/lib/db';
import { capTranscript, formatPastChats, LIST_CHATS_TOOL, listChats, PAST_CHATS_TOOL, parsePastChatSpeaker, READ_CHAT_TOOL, readChat, searchPastChats, START_CHAT_TOOL } from '../src/lib/pastChats';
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
  const search = jest.fn(async (query: string, speaker: 'user' | 'assistant' | 'all') => formatPastChats(query, await searchPastChats(db, query, 'now', 8, speaker)));
  const r = await runTurn({ messages: [], deps: { stream, search: null, chats: { search } }, signal: new AbortController().signal, onUpdate: () => {} });
  expect(seen[0].tools).toEqual([PAST_CHATS_TOOL]);
  expect(search).toHaveBeenCalledWith('hotel', 'user');
  expect(r.rounds[0].calls[0].result).toContain('chat:paris');
  expect(r).toMatchObject({ status: 'done', content: 'You picked the Lutetia.' });
});

test('read_chat gives the title, dates and finished messages in order, with roles', async () => {
  await q.insertMessage(db, { id: 'half', chatId: 'paris', role: 'assistant', content: 'Half-written draft', status: 'stopped', createdAt: Date.now() });
  const out = await readChat(db, 'chat:paris');
  expect(out).toMatch(/^"Paris trip" \(chat:paris\), started .*, 2 messages\./);
  expect(out.indexOf('User: Book the Hotel Lutetia')).toBeLessThan(out.indexOf('Assistant: The Lutetia is a classic'));
  expect(out).not.toContain('Half-written');
  expect(await readChat(db, 'nope')).toBe('No chat with id "nope". Use list_chats or search_past_chats to find its id.');
});

test('read_chat includes the text of saved documents and transcripts', async () => {
  await q.insertMessage(db, { id: 'walk', chatId: 'paris', role: 'user', content: '', status: 'done', createdAt: Date.now() });
  await q.insertAttachment(db, { id: 'w1', messageId: 'walk', kind: 'document', name: 'walk.txt', mime: 'text/plain', size: 10, uri: 'file://w', text: 'Decided to fly on Friday.' });
  expect(await readChat(db, 'paris')).toContain('User: [attachment: walk.txt]\nDecided to fly on Friday.');
});

test('read_chat caps a long chat, keeping its start and the latest turns', async () => {
  await q.createChat(db, { id: 'long', title: 'Long' });
  for (let i = 0; i < 60; i++) await say('long', `turn ${i} ${'x'.repeat(400)}`, i % 2 ? 'assistant' : 'user');
  const out = await readChat(db, 'long');
  expect(out.length).toBeLessThan(12_300);
  expect(out).toContain('User: turn 0 ');
  expect(out).toContain('Assistant: turn 59 ');
  expect(out).toMatch(/\[… \d+ messages from the middle of this chat omitted …\]/);
  expect(out).not.toContain('turn 30 ');
  // one huge message is cut on its own instead of crowding out the rest
  const huge = capTranscript(['User: ' + 'y'.repeat(50_000), 'Assistant: short'], 12_000);
  expect(huge.length).toBeLessThan(12_000);
  expect(huge).toContain('[message cut]');
  expect(huge).toContain('Assistant: short');
});

test('list_chats lists recent chats first with folder and pin, filters by title, and limits', async () => {
  const folder = await q.createFolder(db, 'Travel');
  await q.updateChat(db, 'paris', { folderId: folder.id, pinned: true });
  for (let i = 0; i < 20; i++) {
    await q.createChat(db, { id: 'c' + i, title: `Chat ${i}` });
    await db.runAsync('UPDATE chats SET updated_at=? WHERE id=?', 1000 + i, 'c' + i);
  }
  await db.runAsync('UPDATE chats SET updated_at=? WHERE id=?', 5000, 'paris');
  const out = await listChats(db, { excludeChatId: 'now' });
  const lines = out.split('\n');
  expect(lines).toHaveLength(15);
  expect(lines[0]).toMatch(/^- "Paris trip" \(chat:paris, last active .*, folder: Travel, pinned\)$/);
  expect(lines[1]).toContain('chat:c19');
  expect(out).not.toContain('chat:now');
  expect((await listChats(db, { limit: 3 })).split('\n')).toHaveLength(3);
  expect((await listChats(db, { limit: 500 })).split('\n')).toHaveLength(22);
  expect(await listChats(db, { query: 'PARIS' })).toContain('chat:paris');
  expect(await listChats(db, { query: '%' })).toBe('No chats with "%" in the title.');
});

test('agent offers a tool per chat method and parses truncated arguments', async () => {
  const seen: any[] = [];
  let i = 0;
  const rounds: any[][] = [
    [{ type: 'tool_calls', calls: [
      { id: 'r', type: 'function', function: { name: 'read_chat', arguments: '{"id":"paris"}' } },
      { id: 'l', type: 'function', function: { name: 'list_chats', arguments: '{"limit": 5, "query":"tri' } },
      { id: 's', type: 'function', function: { name: 'start_chat', arguments: '{"message":"Plan a Rome trip","title":"Rome' } },
    ] }, { type: 'done' }],
    [{ type: 'content', text: 'Done.' }, { type: 'done' }],
  ];
  const stream = async function* (msgs: any, tools: any) {
    seen.push({ tools });
    yield* rounds[i++];
  };
  const chats = { search: jest.fn(), read: jest.fn(async (id: string) => readChat(db, id)), list: jest.fn(async () => 'list'), start: jest.fn(async () => 'Started "Rome" (chat:x)') };
  const r = await runTurn({ messages: [], deps: { stream, search: null, chats }, signal: new AbortController().signal, onUpdate: () => {} });
  expect(seen[0].tools).toEqual([PAST_CHATS_TOOL, READ_CHAT_TOOL, LIST_CHATS_TOOL, START_CHAT_TOOL]);
  expect(chats.read).toHaveBeenCalledWith('paris');
  expect(chats.list).toHaveBeenCalledWith({ limit: 5, query: 'tri' });
  expect(chats.start).toHaveBeenCalledWith({ message: 'Plan a Rome trip', title: 'Rome' });
  expect(r.rounds[0].calls[0].result).toContain('User: Book the Hotel Lutetia');
  expect(r.status).toBe('done');
});
