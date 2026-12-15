import * as q from '../src/lib/db';
import { memoryDb } from './fakes/sqlite';

const msg = (o: Partial<q.Message>): q.Message => ({
  id: Math.random().toString(36).slice(2),
  chatId: 'c1',
  role: 'user',
  content: '',
  status: 'done',
  createdAt: Date.now(),
  ...o,
});

let db: q.DB;
beforeEach(async () => {
  db = memoryDb();
  await q.migrate(db);
  await q.createChat(db, { id: 'c1', title: 'Paris trip' });
});

test('migrate is idempotent', async () => {
  await q.migrate(db);
});

test('round-trips message json fields and attachments', async () => {
  const m = msg({
    id: 'm1',
    role: 'assistant',
    content: 'x',
    sources: [{ title: 'T', url: 'u', snippet: 's' }],
    rounds: [{ calls: [{ id: 'a', name: 'web_search', args: '{}', result: 'r' }] }],
    meta: { tps: 50 },
  });
  await q.insertMessage(db, m);
  await q.insertAttachment(db, { id: 'a1', messageId: 'm1', kind: 'image', name: 'p.jpg', mime: 'image/jpeg', size: 10, uri: 'file:///p.jpg', width: 1, height: 2 });
  const [got] = await q.listMessages(db, 'c1');
  expect(got.sources![0].url).toBe('u');
  expect(got.rounds![0].calls[0].name).toBe('web_search');
  expect(got.meta).toEqual({ tps: 50 });
  expect(got.attachments![0]).toMatchObject({ kind: 'image', width: 1 });
});

test('search finds message text with prefix and highlights', async () => {
  await q.insertMessage(db, msg({ content: 'The Eiffel Tower is tall' }));
  const hits = await q.search(db, 'eiff');
  const hit = hits.find((h) => h.messageId);
  expect(hit).toMatchObject({ chatId: 'c1', chatTitle: 'Paris trip' });
  expect(hit!.snippet).toContain('\u0001Eiffel\u0002');
});

test('search matches chat titles', async () => {
  const hits = await q.search(db, 'paris');
  expect(hits.some((h) => h.messageId === null && h.chatId === 'c1')).toBe(true);
});

test('search survives fts syntax', async () => {
  await q.insertMessage(db, msg({ content: 'a "quoted" thing' }));
  for (const s of ['"', 'a*', '-x', 'AND', 'col:val', '(', 'NEAR(', '%_']) await expect(q.search(db, s)).resolves.toBeDefined();
});

test('search index follows updates and deletes', async () => {
  await q.insertMessage(db, msg({ id: 'm9', content: 'alpha' }));
  await q.updateMessage(db, 'm9', { content: 'bravo' });
  expect(await q.search(db, 'alpha')).toHaveLength(0);
  expect((await q.search(db, 'bravo')).length).toBe(1);
  await q.deleteChat(db, 'c1');
  expect(await q.search(db, 'bravo')).toHaveLength(0);
});

test('deleting a folder keeps its chats', async () => {
  const f = await q.createFolder(db, 'Work');
  await q.updateChat(db, 'c1', { folderId: f.id });
  expect((await q.getChat(db, 'c1'))!.folderId).toBe(f.id);
  await q.deleteFolder(db, f.id);
  expect((await q.getChat(db, 'c1'))!.folderId).toBeNull();
});

test('pin and rename', async () => {
  await q.updateChat(db, 'c1', { pinned: true, title: 'Renamed' });
  expect(await q.getChat(db, 'c1')).toMatchObject({ pinned: true, title: 'Renamed' });
  expect((await q.listChats(db))[0].pinned).toBe(true);
});

test('recoverInterrupted marks streaming messages stopped', async () => {
  await q.insertMessage(db, msg({ id: 's', role: 'assistant', status: 'streaming', content: 'part' }));
  await q.recoverInterrupted(db);
  expect((await q.listMessages(db, 'c1'))[0]).toMatchObject({ status: 'stopped', content: 'part' });
});

test('deleteMessagesFrom truncates tail', async () => {
  await q.insertMessage(db, msg({ id: '1', createdAt: 1 }));
  await q.insertMessage(db, msg({ id: '2', createdAt: 2 }));
  await q.insertMessage(db, msg({ id: '3', createdAt: 3 }));
  await q.deleteMessagesFrom(db, 'c1', 2);
  expect((await q.listMessages(db, 'c1')).map((m) => m.id)).toEqual(['1']);
});

test('settings round trip', async () => {
  expect(await q.getSetting(db, 'k')).toBeNull();
  await q.setSetting(db, 'k', 'v1');
  await q.setSetting(db, 'k', 'v2');
  expect(await q.getSetting(db, 'k')).toBe('v2');
});

test('folders listed in sort order', async () => {
  await q.createFolder(db, 'B');
  await q.createFolder(db, 'A');
  expect((await q.listFolders(db)).map((f) => f.name)).toEqual(['B', 'A']);
  const [f] = await q.listFolders(db);
  await q.renameFolder(db, f.id, 'Z');
  expect((await q.listFolders(db))[0].name).toBe('Z');
});
