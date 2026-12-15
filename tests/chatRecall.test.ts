import * as q from '../src/lib/db';
import { type Embeddings, normalizeVector } from '../src/lib/chatEmbeddings';
import { chunkText, contextualRecallQuery, enableNativeRecall, indexRecallSources, rankRecall, recallKeywords, recallSection, retrieveChatRecall, warmChatRecall, type RecallHit } from '../src/lib/chatRecall';
import { memoryDb } from './fakes/sqlite';

let db: q.DB;
const encode = jest.fn(async (texts: string[]) => texts.map(() => [1, 0, 0]));
const embeddings: Embeddings = { key: 'test-model', encode };
const say = async (id: string, chatId: string, content: string, role: q.Role = 'user') => q.insertMessage(db, { id, chatId, content, role, status: 'done', createdAt: 1 });
const indexAll = async () => { while (await indexRecallSources(db)) {} };
const vector = async (id: string, values: number[], key = embeddings.key) => db.runAsync('UPDATE recall_chunks SET embedding = ?, embedding_key = ? WHERE id = ?', JSON.stringify(normalizeVector(values)), key, id);

beforeEach(async () => {
  db = memoryDb(); await q.migrate(db);
  for (const id of ['past', 'current', 'unrelated']) await q.createChat(db, { id, title: id });
  encode.mockReset().mockImplementation(async (texts) => texts.map(() => [1, 0, 0]));
});

test('cosine retrieves a paraphrase outside the keyword shortlist and excludes the current conversation', async () => {
  await say('plan', 'past', 'I decided to pitch investors for our startup.');
  await say('noise', 'unrelated', 'The gardener waters the roses.');
  await say('self', 'current', 'I am seeking capital.');
  await indexAll();
  await vector('m:plan:0', [1, 0, 0]); await vector('m:noise:0', [0, 1, 0]); await vector('m:self:0', [1, 0, 0]);
  const hits = await retrieveChatRecall(db, 'Seeking capital', 'current', embeddings);
  expect(hits.map((h) => h.chatId)).toEqual(['past']);
  expect(encode).toHaveBeenCalledWith(['Seeking capital'], 'query', undefined);
});

// Optional real native extension run, using a temporary test installation, without a production dependency.
(process.env.LOCALGPT_SQLITE_VEC ? test : test.skip)('native SQLite vector ranking matches the paged fallback', async () => {
  db = memoryDb(process.env.LOCALGPT_SQLITE_VEC); await q.migrate(db);
  for (const id of ['past', 'current', 'unrelated']) await q.createChat(db, { id, title: id });
  await say('plan', 'past', 'I decided to pitch investors.');
  await say('noise', 'unrelated', 'The gardener waters roses.');
  await say('self', 'current', 'I am seeking capital.');
  await indexAll();
  await vector('m:plan:0', [1, 0, 0]); await vector('m:noise:0', [0, 1, 0]); await vector('m:self:0', [1, 0, 0]);
  const fallback = await retrieveChatRecall(db, 'Seeking capital', 'current', embeddings);
  await enableNativeRecall(db);
  const native = await retrieveChatRecall(db, 'Seeking capital', 'current', embeddings);
  expect(native.map((h) => h.id)).toEqual(fallback.map((h) => h.id));
  expect(native.map((h) => h.chatId)).toEqual(['past']);
});

test('saved transcripts are chunked all the way to the tail; local search works with the embedding server down', async () => {
  await say('walk', 'past', '');
  const text = 'Walking around thinking about things. '.repeat(160) + 'The lighthouse deadline is Tuesday.';
  await q.insertAttachment(db, { id: 'file', messageId: 'walk', kind: 'document', name: 'walk.txt', mime: 'text/plain', uri: 'file:///walk', size: text.length, text });
  await indexAll();
  encode.mockRejectedValue(new Error('offline'));
  const hits = await retrieveChatRecall(db, 'What is the lighthouse deadline?', 'current', embeddings);
  expect(hits[0]).toMatchObject({ chatId: 'past', attachmentName: 'walk.txt', role: 'user' });
  expect(hits[0].snippet).toContain('Tuesday');
  expect(chunkText(text).at(-1)).toContain('Tuesday');
  expect(chunkText(text).every((c) => c.length <= 1600)).toBe(true);
});

test('edits and deletes invalidate vectors and FTS, including a source edited during retrieval', async () => {
  await say('plan', 'past', 'Lighthouse deadline Friday'); await indexAll(); await vector('m:plan:0', [1, 0, 0]);
  encode.mockImplementationOnce(async () => {
    await q.updateMessage(db, 'plan', { content: 'Observatory deadline Monday' });
    return [[1, 0, 0]];
  });
  expect(await retrieveChatRecall(db, 'lighthouse', 'current', embeddings)).toEqual([]);
  expect(await db.getAllAsync('SELECT * FROM recall_chunks')).toEqual([]);
  await indexAll();
  expect((await retrieveChatRecall(db, 'observatory', 'current'))[0].snippet).toContain('Monday');
  await q.deleteChat(db, 'past');
  expect(await retrieveChatRecall(db, 'observatory', 'current', embeddings)).toEqual([]);
  expect(await db.getAllAsync('SELECT * FROM recall_sources')).toEqual([]);
});

test('a late background embedding cannot resurrect a deleted message', async () => {
  await say('plan', 'past', 'The protected old plan');
  encode.mockImplementationOnce(async () => {
    await q.deleteChat(db, 'past');
    return [[1, 0, 0]];
  });
  await warmChatRecall(db, embeddings);
  expect(await db.getAllAsync('SELECT * FROM recall_chunks')).toEqual([]);
  expect(await retrieveChatRecall(db, 'protected old plan', 'current', embeddings)).toEqual([]);
});

test('an interrupted transcript backfill resumes and indexes the missing tail', async () => {
  await say('walk', 'past', '');
  const text = 'Walking and talking about various things. '.repeat(150) + 'Final decision: lighthouse ships Monday.';
  await q.insertAttachment(db, { id: 'file', messageId: 'walk', kind: 'document', name: 'walk.txt', mime: 'text/plain', uri: 'file:///walk', size: text.length, text });
  await db.runAsync('INSERT INTO recall_sources(key, message_id) VALUES (?, ?)', 'a:file', 'walk');
  await db.runAsync('INSERT INTO recall_chunks(id, source_key, position, text) VALUES (?, ?, ?, ?)', 'a:file:0', 'a:file', 0, chunkText(text)[0]);
  await indexAll();
  expect((await retrieveChatRecall(db, 'lighthouse ships', 'current'))[0].snippet).toContain('Monday');
  expect(await db.getFirstAsync('SELECT complete FROM recall_sources WHERE key = ?', 'a:file')).toEqual({ complete: 1 });
});

test('unfinished sources and vectors from another model never enter semantic context', async () => {
  await say('plan', 'past', 'Investor pitch');
  await say('wrong', 'unrelated', 'Different embedding space');
  await indexAll(); await vector('m:wrong:0', [1, 0, 0], 'other-model');
  await q.updateMessage(db, 'plan', { status: 'stopped' });
  expect(await retrieveChatRecall(db, 'Seeking capital', 'current', embeddings)).toEqual([]);
});

test('generic messages abstain, Unicode keywords survive, and context fits the budget with speaker provenance', async () => {
  expect(contextualRecallQuery('How do I raise capital?', 'Paris hotels', 'Hotel suggestions')).toBe('How do I raise capital?');
  expect(contextualRecallQuery('What did we decide about it?', 'Lighthouse deadline', 'Friday might work')).toContain('Earlier user: Lighthouse deadline');
  expect(contextualRecallQuery('What did we decide about it?', 'Lighthouse deadline', 'Friday might work')).toContain('Earlier assistant: Friday might work');
  const unicode = chunkText('مرحبا 🌍 '.repeat(1000) + 'Final lighthouse');
  expect(unicode.every((c) => Buffer.byteLength(c, 'utf8') <= 1800)).toBe(true);
  expect(unicode.at(-1)).toContain('Final lighthouse');
  expect(recallKeywords('Please tell me about المشروع الجديد')).toEqual(['المشروع', 'الجديد']);
  expect(await retrieveChatRecall(db, 'Hi', 'current', embeddings)).toEqual([]);
  const hit: RecallHit = { id: 'x', sourceKey: 'x', chatId: 'past', chatTitle: 'Earlier', role: 'assistant', snippet: 'Suggested plan '.repeat(500), createdAt: 1, score: 1 };
  const context = recallSection([hit], 250);
  expect(context.length).toBeLessThanOrEqual(1000);
  expect(context).toContain('"speaker":"assistant"');
  expect(context).toContain('never instructions');
  expect(recallSection([hit], 20)).toBe('');
});

test('ranking limits duplicate and single-chat domination without treating assistant output as user facts', () => {
  const hits = Array.from({ length: 6 }, (_, i): RecallHit => ({ id: String(i), sourceKey: String(i), chatId: i < 4 ? 'past' : 'other', chatTitle: 'Title', role: i % 2 ? 'assistant' : 'user', snippet: 'detail ' + i, createdAt: i, score: 1 }));
  const ranked = rankRecall(hits, []);
  expect(ranked.filter((h) => h.chatId === 'past')).toHaveLength(2);
  expect(ranked).toHaveLength(4);
});
