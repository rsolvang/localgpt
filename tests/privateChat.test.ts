import * as q from '../src/lib/db';
import { memoryDb } from './fakes/sqlite';
import { DEFAULT_SETTINGS } from '../src/lib/settings';
import { PrivateRecall } from '../src/lib/privateRecall';
import { privateChatReply } from '../src/lib/privateChat';
import { createChatTools } from '../src/lib/chatTools';
import type { PrivateEntry } from '../src/lib/privateVault';

const mockStream = jest.fn();
const mockBrowse = jest.fn<any, any[]>(async () => ({ result: 'Browser checked the project dashboard.' }));
const mockCode = jest.fn<any, any[]>(async () => ({ result: '4', run: { language: 'python', code: 'print(2+2)', status: 'done', output: [{ type: 'stdout', text: '4' }], files: [], notes: [], uploaded: [] }, attachments: [] }));
jest.mock('@/lib/llm', () => ({ ...jest.requireActual('@/lib/llm'), streamChat: (...args: unknown[]) => mockStream(...args) }));
jest.mock('@/lib/browser', () => ({ ...jest.requireActual('@/lib/browser'), browse: (...args: unknown[]) => mockBrowse(...(args as [])) }));
jest.mock('@/lib/code', () => ({ ...jest.requireActual('@/lib/code'), runCode: (...args: unknown[]) => mockCode(...(args as [])) }));
jest.mock('@/lib/chatEmbeddings', () => ({ ...jest.requireActual('@/lib/chatEmbeddings'), chatEmbeddings: () => ({ key: 'test', encode: async () => { throw new Error('offline'); } }) }));
jest.mock('@/lib/settings', () => ({ ...jest.requireActual('@/lib/settings'), getSecret: async () => '', secretFor: () => null }));
jest.mock('@/lib/attachments', () => ({ readImageDataUri: async () => '', attachmentDir: () => {}, deleteAttachmentFiles: () => {} }));

test('private replies read saved memory and execute the real agent browser/Python dispatch without memory writes or public recall', async () => {
  const db = memoryDb(); await q.migrate(db);
  await db.runAsync('INSERT INTO memories(id,text,created_at,updated_at) VALUES (?,?,?,?)', 'memory', 'Read-only memory preference: concise bullets', 1, 1);
  await q.createChat(db, { id: 'public', title: 'Public chat' });
  await q.insertMessage(db, { id: 'public-msg', chatId: 'public', role: 'user', content: 'Public lighthouse sentinel', status: 'done', createdAt: 1 });
  const settings = { ...DEFAULT_SETTINGS, searchProvider: 'off' as const, imageUrl: '', browserUrl: 'http://browser', codeUrl: 'http://code', memory: true, pastChats: true };
  const entry: PrivateEntry = { id: 'private-current', kind: 'chat', title: 'Private', text: '', references: [], updatedAt: 1, messages: [{ role: 'user', content: 'Check the lighthouse dashboard in a browser and calculate 2+2 using Python.' }] };
  const past: PrivateEntry = { ...entry, id: 'private-past', title: 'Private history', messages: [{ role: 'user', content: 'Private lighthouse deadline is Friday.' }] };
  let round = 0;
  mockStream.mockImplementation(async function* () {
    if (round++ === 0) yield { type: 'tool_calls', calls: [
      { id: 'browser', type: 'function', function: { name: 'browse', arguments: '{"task":"Check the dashboard"}' } },
      { id: 'python', type: 'function', function: { name: 'run_code', arguments: '{"language":"python","code":"print(2+2)"}' } },
    ] };
    else { yield { type: 'content', text: 'The dashboard is checked. The answer is 4.' }; yield { type: 'done', finishReason: 'stop' }; }
  });
  const result = await privateChatReply({ entry, entries: [entry, past], authenticated: true, settings, db, nCtx: 8192, assistantId: 'private-asst', signal: new AbortController().signal, valid: () => true, recall: new PrivateRecall(), onUpdate: () => {} });
  expect(result.status).toBe('done');
  const first = mockStream.mock.calls[0][0];
  expect(first.messages[0].content).toContain('Read-only memory preference');
  expect(first.messages[0].content).toContain('Private lighthouse deadline is Friday');
  expect(first.messages[0].content).not.toContain('Public lighthouse sentinel');
  expect(first.tools.map((t: any) => t.function.name)).toEqual(expect.arrayContaining(['browse', 'run_code']));
  expect(first.tools.map((t: any) => t.function.name)).not.toContain('remember');
  expect(mockBrowse).toHaveBeenCalledTimes(1); expect(mockCode).toHaveBeenCalledTimes(1);
  expect(mockCode.mock.calls[0][1]).toBe('private-private-current');
  expect(result.rounds[0].calls.some((c) => c.code?.output[0].text === '4')).toBe(true);
  expect(await db.getAllAsync('SELECT text FROM memories')).toEqual([{ text: 'Read-only memory preference: concise bullets' }]);
  expect((await q.listMessages(db, 'public')).map((m) => m.content)).toEqual(['Public lighthouse sentinel']);
});

test('private policy strips the remember callback even if a caller accidentally supplies one', () => {
  const remember = jest.fn(async () => 'written');
  const deps = createChatTools({ settings: DEFAULT_SETTINGS, apiKey: '', chatId: 'x', messageId: 'y', files: [], private: true, remember });
  expect(deps.remember).toBeNull();
});

test('a new private chat opened without unlocking can still search other private chats, after biometric unlock on demand', async () => {
  const db = memoryDb(); await q.migrate(db);
  mockStream.mockReset();
  const settings = { ...DEFAULT_SETTINGS, searchProvider: 'off' as const, imageUrl: '', memory: false, pastChats: true };
  const entry: PrivateEntry = { id: 'fresh', kind: 'chat', title: 'whos Hadeel', text: '', references: [], updatedAt: 2, messages: [{ role: 'user', content: 'who is Hadeel? check other chats' }] };
  const past: PrivateEntry = { ...entry, id: 'old', title: 'Team notes', updatedAt: 1, messages: [{ role: 'user', content: 'Hadeel is the designer on the Tilawa project.' }] };
  const unlockHistory = jest.fn(async () => [entry, past]);
  let round = 0;
  mockStream.mockImplementation(async function* () {
    if (round++ === 0) yield { type: 'tool_calls', calls: [{ id: 'past', type: 'function', function: { name: 'search_past_chats', arguments: '{"query":"Hadeel"}' } }] };
    else { yield { type: 'content', text: 'Hadeel is the Tilawa designer.' }; yield { type: 'done', finishReason: 'stop' }; }
  });
  const result = await privateChatReply({ entry, entries: [entry], authenticated: false, unlockHistory, settings, db, nCtx: 8192, assistantId: 'a', signal: new AbortController().signal, valid: () => true, recall: new PrivateRecall(), onUpdate: () => {} });
  expect(result.status).toBe('done');
  const names = mockStream.mock.calls[0][0].tools.map((t: any) => t.function.name);
  expect(names).toContain('search_past_chats');
  for (const regularOnly of ['read_chat', 'list_chats', 'start_chat']) expect(names).not.toContain(regularOnly);
  expect(mockStream.mock.calls[0][0].messages[0].content).not.toMatch(/read_chat|list_chats|start_chat/);
  expect(unlockHistory).toHaveBeenCalledTimes(1);
  const toolResult = mockStream.mock.calls[1][0].messages.find((m: any) => m.role === 'tool');
  expect(toolResult.content).toContain('designer on the Tilawa project');
});
