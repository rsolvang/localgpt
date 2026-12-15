import { runTurn } from '../src/lib/agent';
import * as q from '../src/lib/db';
import * as mem from '../src/lib/memories';
import { memoryPrompt } from '../src/lib/context';
import { memoryDb } from './fakes/sqlite';

let db: q.DB;
beforeEach(async () => {
  db = memoryDb();
  await q.migrate(db);
  await q.createChat(db, { id: 'c1' });
});

test('add, edit, delete and clear memories', async () => {
  const a = await mem.addMemory(db, '  Prefers metric units ', 'c1');
  await mem.addMemory(db, 'Lives in Riyadh');
  expect((await mem.listMemories(db)).map((m) => m.text)).toEqual(['Prefers metric units', 'Lives in Riyadh']);
  expect(a.chatId).toBe('c1');

  await mem.updateMemory(db, a.id, 'Prefers imperial units');
  expect((await mem.listMemories(db))[0].text).toBe('Prefers imperial units');

  await mem.deleteMemory(db, a.id);
  expect((await mem.listMemories(db)).map((m) => m.text)).toEqual(['Lives in Riyadh']);

  await mem.clearMemories(db);
  expect(await mem.listMemories(db)).toEqual([]);
});

test('memories outlive the chat they came from', async () => {
  await mem.addMemory(db, 'Has a dog named Rex', 'c1');
  await q.deleteChat(db, 'c1');
  expect((await mem.listMemories(db))[0]).toMatchObject({ text: 'Has a dog named Rex', chatId: null });
});

test('rememberOnce skips case/punctuation duplicates', async () => {
  expect(await mem.rememberOnce(db, 'Is vegetarian.')).not.toBeNull();
  expect(await mem.rememberOnce(db, 'is VEGETARIAN')).toBeNull();
  expect(await mem.rememberOnce(db, '  ')).toBeNull();
  expect(await mem.listMemories(db)).toHaveLength(1);
});

test('parseExtraction tolerates fences, think blocks and prose', () => {
  expect(mem.parseExtraction('<think>hmm {"add":["no"]}</think>Sure!\n```json\n{"add": ["Uses Arch Linux"], "update": [{"n": 2, "text": "Works at Acme"}]}\n```')).toEqual({
    add: ['Uses Arch Linux'],
    update: [{ n: 2, text: 'Works at Acme' }],
  });
  expect(mem.parseExtraction('["Speaks Arabic"]')).toEqual({ add: ['Speaks Arabic'], update: [] });
  expect(mem.parseExtraction('{"add": [], "update": []}')).toEqual({ add: [], update: [] });
});

test('parseExtraction drops junk', () => {
  expect(mem.parseExtraction('nothing to save')).toEqual({ add: [], update: [] });
  expect(mem.parseExtraction('{"add": [')).toEqual({ add: [], update: [] });
  expect(mem.parseExtraction(`{"add": [42, "", "ok", "${'x'.repeat(400)}", "Likes jazz"], "update": [{"n": 0, "text": "x y z"}, {"n": "a"}, {"n": 1, "text": "Likes  blues"}]}`)).toEqual({
    add: ['Likes jazz'],
    update: [{ n: 1, text: 'Likes blues' }],
  });
});

test('applyExtraction updates by number and dedupes adds', async () => {
  await mem.addMemory(db, 'Lives in Jeddah');
  const existing = await mem.listMemories(db);
  const n = await mem.applyExtraction(db, { add: ['lives in jeddah', 'Has two kids', 'Has two kids.'], update: [{ n: 1, text: 'Lives in Riyadh' }, { n: 9, text: 'ghost' }] }, existing, 'c1');
  expect(n).toBe(2);
  expect((await mem.listMemories(db)).map((m) => m.text)).toEqual(['Lives in Riyadh', 'Has two kids']);
});

test('parseRememberArgs handles truncated JSON', () => {
  expect(mem.parseRememberArgs('{"fact": "Is left-handed"}')).toBe('Is left-handed');
  expect(mem.parseRememberArgs('{"fact": "Is left-handed')).toBe('Is left-handed');
  expect(mem.parseRememberArgs('{}')).toBe('');
});

test('memoryPrompt lists memories compactly', () => {
  expect(memoryPrompt([])).toContain('remember tool');
  expect(memoryPrompt(['A', 'B'])).toMatch(/\n- A\n- B$/);
});

test('the remember tool is offered when memory is on and saves the fact', async () => {
  const seen: any[] = [];
  const rounds: any[][] = [
    [{ type: 'tool_calls', calls: [{ id: 'r1', type: 'function', function: { name: 'remember', arguments: '{"fact":"Is vegetarian"}' } }] }, { type: 'done', finishReason: 'tool_calls' }],
    [{ type: 'content', text: 'Noted.' }, { type: 'done', finishReason: 'stop' }],
  ];
  let i = 0;
  const stream = async function* (msgs: any, tools: any) {
    seen.push(tools);
    yield* rounds[i++];
  };
  const r = await runTurn({ messages: [], deps: { stream, search: null, remember: (f) => mem.rememberFact(db, f, 'c1') }, signal: new AbortController().signal, onUpdate: () => {} });
  expect(seen[0].map((t: any) => t.function.name)).toEqual(['remember']);
  expect(r.rounds[0].calls[0].result).toBe('Saved to memory.');
  expect((await mem.listMemories(db))[0]).toMatchObject({ text: 'Is vegetarian', chatId: 'c1' });
});
