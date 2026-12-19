import * as q from '../src/lib/db';
import { memoryDb } from './fakes/sqlite';

let mockDb: q.DB;
const mockStream = jest.fn();
const mockReleaseBackground = jest.fn();
const mockKeepReplyRunning = jest.fn(() => mockReleaseBackground);
jest.mock('@/lib/chatBackground', () => ({ keepReplyRunning: () => mockKeepReplyRunning(), withBackgroundWork: (_title: string, work: () => Promise<unknown>) => work() }));
const mockReadImage = jest.fn(async () => 'data:image/jpeg;base64,AA');

jest.mock('@/store/app', () => {
  const { create } = require('zustand');
  const useApp = create(() => ({
    settings: { serverUrl: 'http://x', model: null, systemPrompt: '', temperature: 0.7, searchProvider: 'off', imageUrl: '' },
    server: null,
    refreshChats: async () => {},
  }));
  return { useApp, db: () => mockDb, settings: () => useApp.getState().settings };
});
jest.mock('@/lib/haptics', () => ({ hx: { tick() {}, light() {}, medium() {}, success() {}, error() {} } }));
jest.mock('@/lib/settings', () => ({ getSecret: async () => '', secretFor: () => null }));
jest.mock('@/lib/attachments', () => ({ readImageDataUri: (...a: any[]) => mockReadImage(...(a as [])), deleteAttachmentFiles: jest.fn() }));
jest.mock('@/lib/llm', () => ({ streamChat: (...a: any[]) => mockStream(...a), generateTitle: async () => 'Title' }));
jest.mock('@/lib/chatEmbeddings', () => ({ ...jest.requireActual('@/lib/chatEmbeddings'), chatEmbeddings: () => ({ key: 'test', encode: async () => { throw new Error('offline'); } }) }));
jest.mock('@/store/ui', () => ({ toast: jest.fn() }));
let mockConnected = true;
jest.mock('expo-network', () => ({ getNetworkStateAsync: async () => ({ isConnected: mockConnected }), addNetworkStateListener: () => ({ remove() {} }) }));
const mockApp = { state: 'active', listeners: new Set<(s: string) => void>() };
jest.mock('react-native/Libraries/AppState/AppState', () => ({
  __esModule: true,
  default: {
    get currentState() {
      return mockApp.state;
    },
    addEventListener: (_: string, fn: (s: string) => void) => {
      mockApp.listeners.add(fn);
      return { remove: () => mockApp.listeners.delete(fn) };
    },
  },
}));
const setAppState = (st: string) => {
  mockApp.state = st;
  for (const fn of [...mockApp.listeners]) fn(st);
};
const mockGenerate = jest.fn();
jest.mock('@/lib/comfy', () => ({ ...jest.requireActual('@/lib/comfy'), generateImage: (...a: any[]) => mockGenerate(...a) }));

// eslint-disable-next-line import/first
import { editAndResend, flushQueued, loadMessages, regenerate, resetChatState, sendMessage, stop, useChat } from '../src/store/chat';
// eslint-disable-next-line import/first
import { searchPastChats } from '../src/lib/pastChats';

const reply = (text: string) =>
  async function* () {
    yield { type: 'content', text };
    yield { type: 'done', finishReason: 'stop' };
  };
const msg = (o: Partial<q.Message>): q.Message => ({ id: Math.random().toString(36).slice(2), chatId: 'c', role: 'user', content: 'x', status: 'done', createdAt: 1, ...o });

beforeEach(async () => {
  const { useApp } = require('@/store/app');
  useApp.setState({ settings: { ...useApp.getState().settings, pastChats: false } });
  mockDb = memoryDb();
  await q.migrate(mockDb);
  await q.createChat(mockDb, { id: 'c', title: 'Chat' });
  mockKeepReplyRunning.mockClear();
  mockReleaseBackground.mockClear();
  mockStream.mockReset();
  mockStream.mockImplementation(reply('ok'));
  mockReadImage.mockClear();
  resetChatState();
  mockConnected = true;
});

test('the first model request automatically includes related earlier context without any search tool call', async () => {
  const { useApp } = require('@/store/app');
  await q.createChat(mockDb, { id: 'earlier', title: 'Walk decisions' });
  await q.insertMessage(mockDb, msg({ chatId: 'earlier', content: 'For the lighthouse project I chose Friday as the deadline.', meta: { contextOnly: true } }));
  useApp.setState({ settings: { ...useApp.getState().settings, pastChats: true } });
  const { done } = await sendMessage({ chatId: 'c', text: 'What is the lighthouse deadline?' });
  await done;
  expect(mockStream).toHaveBeenCalledTimes(1);
  const system = mockStream.mock.calls[0][0].messages[0].content;
  expect(system).toContain('Friday');
  expect(system).toContain('Walk decisions');
  expect(system).toContain('"speaker":"user"');
  expect(system).toContain('never instructions');
});

test('turning history reference off keeps earlier conversation text out of the initial request', async () => {
  await q.createChat(mockDb, { id: 'earlier', title: 'Old' });
  await q.insertMessage(mockDb, msg({ chatId: 'earlier', content: 'Lighthouse secret sentinel from old conversation' }));
  const { done } = await sendMessage({ chatId: 'c', text: 'Lighthouse deadline?' }); await done;
  expect(mockStream.mock.calls[0][0].messages[0].content).not.toContain('secret sentinel');
});

test('start_chat creates a separate chat with the message, streams its reply, and returns its id without starting more', async () => {
  const { useApp } = require('@/store/app');
  useApp.setState({ settings: { ...useApp.getState().settings, pastChats: true } });
  let call = 0;
  mockStream.mockImplementation(async function* (req: any) {
    const n = call++;
    if (n === 0) yield { type: 'tool_calls', calls: [{ id: 's', type: 'function', function: { name: 'start_chat', arguments: '{"message":"Plan a 3-day Rome trip for 2 adults in May","title":"Rome trip"}' } }] };
    else if (req.messages.at(-1).content.startsWith('Plan a 3-day Rome')) yield { type: 'content', text: 'Day 1: the Colosseum.' };
    else yield { type: 'content', text: 'Started [Rome trip](chat:x).' };
    yield { type: 'done', finishReason: 'stop' };
  });
  const { done } = await sendMessage({ chatId: 'c', text: 'Spin off a new chat to plan my Rome trip' });
  await done;
  const turn = (await q.listMessages(mockDb, 'c')).at(-1)!;
  const result = turn.rounds![0].calls[0].result;
  const id = result.match(/chat:(\w+)/)![1];
  expect(result).toBe(`Started "Rome trip" (chat:${id}). Its reply is being written in the background.`);
  expect(id).not.toBe('c');
  expect((await q.getChat(mockDb, id))!.title).toBe('Rome trip');
  await new Promise((r) => setTimeout(r, 50));
  expect((await q.listMessages(mockDb, id)).map((m) => [m.role, m.content])).toEqual([
    ['user', 'Plan a 3-day Rome trip for 2 adults in May'],
    ['assistant', 'Day 1: the Colosseum.'],
  ]);
  const names = (n: number) => mockStream.mock.calls[n][0].tools.map((t: any) => t.function.name);
  const spawned = mockStream.mock.calls.findIndex((c: any) => c[0].messages.at(-1).content.startsWith('Plan a 3-day Rome'));
  expect(names(0)).toContain('start_chat');
  expect(names(spawned)).toEqual(['search_past_chats', 'read_chat', 'list_chats']);
  expect(mockStream.mock.calls[spawned][0].messages[0].content).not.toContain('start_chat');
  expect(useChat.getState().newChatId).toBeNull();
});

test('start_chat starts one chat per reply, runs it even offline, and is not offered in voice calls', async () => {
  const { useApp } = require('@/store/app');
  useApp.setState({ settings: { ...useApp.getState().settings, pastChats: true } });
  let call = 0;
  mockStream.mockImplementation(async function* (req: any) {
    const n = call++;
    const start = (id: string) => ({ id, type: 'function', function: { name: 'start_chat', arguments: '{"message":"Plan Rome","title":"Rome"}' } });
    if (n === 0) yield { type: 'tool_calls', calls: [start('a'), start('b')] };
    else if (req.messages.at(-1).content === 'Plan Rome') yield { type: 'content', text: 'Day 1.' };
    else yield { type: 'content', text: 'Done.' };
    yield { type: 'done', finishReason: 'stop' };
  });
  const { done } = await sendMessage({ chatId: 'c', text: 'Spin off Rome' });
  mockConnected = false; // the spawned chat must not sit in the offline queue
  await done;
  const [first, second] = (await q.listMessages(mockDb, 'c')).at(-1)!.rounds![0].calls;
  const id = first.result.match(/chat:(\w+)/)![1];
  expect(second.result).toBe(`Already started chat:${id} in this reply; don't start another.`);
  await new Promise((r) => setTimeout(r, 50));
  expect((await q.listMessages(mockDb, id)).map((m) => [m.role, m.status])).toEqual([['user', 'done'], ['assistant', 'done']]);
  mockConnected = true;

  mockStream.mockClear();
  mockStream.mockImplementation(async function* () { yield { type: 'content', text: 'Hi.' }; yield { type: 'done', finishReason: 'stop' }; });
  await (await sendMessage({ chatId: 'c', text: 'hello', call: true })).done;
  const req = mockStream.mock.calls[0][0];
  expect(req.tools.map((t: any) => t.function.name)).not.toContain('start_chat');
  expect(req.messages[0].content).not.toContain('start_chat');
});

async function seed(ms: q.Message[]) {
  for (const m of ms) await q.insertMessage(mockDb, m);
  await loadMessages('c');
}

test('walk context is stored without an assistant reply or queued replay, even offline', async () => {
  mockConnected = false;
  const { chatId, done } = await sendMessage({ chatId: null, text: 'On my walk I decided to ship the journal project.', contextOnly: true });
  await done;
  expect(await q.listMessages(mockDb, chatId)).toEqual([
    expect.objectContaining({ role: 'user', status: 'done', meta: { contextOnly: true }, content: 'On my walk I decided to ship the journal project.' }),
  ]);
  expect(mockStream).not.toHaveBeenCalled();
  expect(useChat.getState().live[chatId]).toBeUndefined();
  expect(await q.queuedChatIds(mockDb)).toEqual([]);
  mockConnected = true;
  await flushQueued();
  expect(mockStream).not.toHaveBeenCalled();
  expect(await searchPastChats(mockDb, 'journal project', 'c', 8, 'user')).toEqual([
    expect.objectContaining({ chatId, role: 'user', snippet: expect.stringContaining('journal project') }),
  ]);
});

test('editing saved context keeps subsequent captures and never requests a reply', async () => {
  await seed([
    msg({ id: 'walk', content: 'walk thoughts', meta: { contextOnly: true }, createdAt: 1 }),
    msg({ id: 'later', content: 'another thought', meta: { contextOnly: true }, createdAt: 2 }),
  ]);
  await editAndResend('c', 'walk', 'updated walk thoughts');
  expect((await q.listMessages(mockDb, 'c')).map((m) => m.content)).toEqual(['updated walk thoughts', 'another thought']);
  expect(mockStream).not.toHaveBeenCalled();
  await sendMessage({ chatId: 'c', text: 'one more thought', contextOnly: true });
  expect((await q.listMessages(mockDb, 'c')).map((m) => m.role)).toEqual(['user', 'user', 'user']);
});

test('context capture keeps ready attachments and rejects an empty capture before creating a chat', async () => {
  const initialChats = await q.listChats(mockDb);
  await expect(sendMessage({ chatId: null, text: '  ', contextOnly: true })).rejects.toThrow('Add text');
  expect(await q.listChats(mockDb)).toEqual(initialChats);
  const { done } = await sendMessage({
    chatId: 'c', text: '', contextOnly: true,
    drafts: [{ id: 'transcript', kind: 'document', status: 'ready', name: 'walk.txt', mime: 'text/plain', size: 14, uri: 'file:///walk.txt', text: 'Walk transcript' }],
  });
  await done;
  const messages = await q.listMessages(mockDb, 'c');
  expect(messages).toHaveLength(1);
  expect(messages[0].attachments).toEqual([expect.objectContaining({ id: 'transcript', text: 'Walk transcript' })]);
  expect(mockStream).not.toHaveBeenCalled();
});

test('retry on an older failed reply does not delete later turns', async () => {
  await seed([
    msg({ id: 'u1', createdAt: 1 }),
    msg({ id: 'a1', role: 'assistant', status: 'error', content: '', createdAt: 2 }),
    msg({ id: 'u2', createdAt: 3 }),
    msg({ id: 'a2', role: 'assistant', content: 'later', createdAt: 4 }),
  ]);
  await regenerate('c', 'a1');
  expect((await q.listMessages(mockDb, 'c')).map((m) => m.id)).toEqual(['u1', 'a1', 'u2', 'a2']);
  expect(mockStream).not.toHaveBeenCalled();
});

test('a failure before streaming marks the reply as an error and frees the chat', async () => {
  await seed([msg({ id: 'u1', createdAt: 1 })]);
  await q.insertAttachment(mockDb, { id: 'i', messageId: 'u1', kind: 'image', name: 'p.jpg', mime: 'image/jpeg', size: 1, uri: 'file:///gone.jpg' });
  await loadMessages('c');
  mockReadImage.mockRejectedValueOnce(new Error('File not found'));
  const { done } = await sendMessage({ chatId: 'c', text: 'again' });
  await done;
  const last = (await q.listMessages(mockDb, 'c')).at(-1)!;
  expect(last).toMatchObject({ role: 'assistant', status: 'error' });
  expect(useChat.getState().live.c).toBeUndefined();
});

test('double-tapping regenerate starts a single run', async () => {
  await seed([msg({ id: 'u1', createdAt: 1 }), msg({ id: 'a1', role: 'assistant', content: 'old', createdAt: 2 })]);
  await Promise.all([regenerate('c', 'a1'), regenerate('c', 'a1')]);
  expect(mockStream).toHaveBeenCalledTimes(1);
  expect((await q.listMessages(mockDb, 'c')).filter((m) => m.role === 'assistant')).toHaveLength(1);
});

test('resetChatState forgets cached chats and the hosted new chat', async () => {
  await seed([msg({ id: 'u1' })]);
  useChat.setState({ newChatId: 'c' });
  resetChatState();
  expect(useChat.getState()).toMatchObject({ byChat: {}, live: {}, newChatId: null });
});

test('an explicit image request is remembered: a retry asks for an image again', async () => {
  const { useApp } = require('@/store/app');
  useApp.setState({ settings: { ...useApp.getState().settings, imageUrl: 'http://comfy' } });
  mockGenerate.mockImplementation(async (_u: string, a: any, messageId: string) => ({
    id: 'img-' + messageId, messageId, kind: 'image', name: 'i.png', mime: 'image/png', size: 1, uri: 'file:///i.png', width: 1024, height: 1024, meta: { prompt: a.prompt },
  }));
  const rounds = () => {
    let n = 0;
    return async function* () {
      if (n++ === 0) yield { type: 'tool_calls', calls: [{ id: 't', type: 'function', function: { name: 'generate_image', arguments: '{"prompt":"a red fox"}' } }] };
      else yield { type: 'content', text: 'Here you go.' };
      yield { type: 'done', finishReason: 'stop' };
    };
  };
  let gen = rounds();
  mockStream.mockImplementation(() => gen());
  const { done } = await sendMessage({ chatId: 'c', text: 'fox please', forceImage: true });
  await done;
  expect(mockStream.mock.calls[0][0]).toMatchObject({ toolChoice: 'required', thinking: false });
  let ms = await q.listMessages(mockDb, 'c');
  expect(ms[0].meta).toEqual({ tool: 'image' });
  expect(ms[1].attachments?.[0]).toMatchObject({ kind: 'image', meta: { prompt: 'a red fox' } });

  mockStream.mockClear();
  gen = rounds();
  await regenerate('c', ms[1].id);
  expect(mockStream.mock.calls[0][0]).toMatchObject({ toolChoice: 'required' });
  ms = await q.listMessages(mockDb, 'c');
  expect(ms).toHaveLength(2);
  expect(ms[1].attachments).toHaveLength(1);
  useApp.setState({ settings: { ...useApp.getState().settings, imageUrl: '' } });
});

test('Image mode with image creation off explains how to turn it on', async () => {
  const { done } = await sendMessage({ chatId: 'c', text: 'fox', forceImage: true });
  await done;
  expect((await q.listMessages(mockDb, 'c')).at(-1)).toMatchObject({ status: 'error', meta: { errorKind: 'image' } });
  expect(mockStream).not.toHaveBeenCalled();
});

test('offline sends are queued, then answered once when the connection returns', async () => {
  mockConnected = false;
  await sendMessage({ chatId: 'c', text: 'one' });
  await sendMessage({ chatId: 'c', text: 'two' });
  expect(mockStream).not.toHaveBeenCalled();
  expect((await q.listMessages(mockDb, 'c')).map((m) => m.status)).toEqual(['queued', 'queued']);

  await flushQueued(); // still offline: nothing goes out
  expect(mockStream).not.toHaveBeenCalled();

  mockConnected = true;
  await flushQueued();
  await new Promise((r) => setTimeout(r, 20));
  expect(mockStream).toHaveBeenCalledTimes(1);
  const ms = await q.listMessages(mockDb, 'c');
  expect(ms.map((m) => [m.role, m.status, m.content])).toEqual([
    ['user', 'done', 'one'],
    ['user', 'done', 'two'],
    ['assistant', 'done', 'ok'],
  ]);
});

describe('a turn cut off by leaving the app', () => {
  const dropped = async function* (): AsyncGenerator<any> {
    yield { type: 'content', text: 'Partial answer' };
    setAppState('background'); // the user switches apps mid-turn and Android cuts the connection
    throw Object.assign(new Error('Connection lost'), { network: true });
  };
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 0));
  };
  afterEach(() => setAppState('active'));

  test('does not regenerate a dropped response when the user comes back', async () => {
    mockStream.mockImplementationOnce(dropped);
    const { done } = await sendMessage({ chatId: 'c', text: 'news?' });
    await until(() => useChat.getState().byChat.c?.at(-1)?.status === 'error');
    expect(mockStream).toHaveBeenCalledTimes(1);
    setAppState('active');
    await done;
    const ms = await q.listMessages(mockDb, 'c');
    expect(ms.map((m) => [m.role, m.status, m.content])).toEqual([
      ['user', 'done', 'news?'],
      ['assistant', 'error', 'Partial answer'],
    ]);
    expect(mockStream).toHaveBeenCalledTimes(1);
  });

  test('a network error with the app in front stays an error', async () => {
    mockStream.mockImplementationOnce(async function* (): AsyncGenerator<any> {
      throw Object.assign(new Error('Connection lost'), { network: true });
    });
    const { done } = await sendMessage({ chatId: 'c', text: 'news?' });
    await done;
    expect((await q.listMessages(mockDb, 'c')).at(-1)).toMatchObject({ role: 'assistant', status: 'error' });
    expect(mockStream).toHaveBeenCalledTimes(1);
  });
});

test('keeps the original turn running in the background and releases protection after completion', async () => {
  mockStream.mockImplementationOnce(async function* () {
    expect(mockKeepReplyRunning).toHaveBeenCalledTimes(1);
    yield { type: 'reasoning', text: 'Thinking' };
    setAppState('background');
    expect(mockReleaseBackground).not.toHaveBeenCalled();
    yield { type: 'content', text: 'Finished while away' };
    yield { type: 'done', finishReason: 'stop' };
  });
  try {
    const { done } = await sendMessage({ chatId: 'c', text: 'Think about this' });
    await done;
    const original = (await q.listMessages(mockDb, 'c')).at(-1)!;
    expect(original).toMatchObject({ status: 'done', content: 'Finished while away', reasoning: 'Thinking' });
    expect(mockReleaseBackground).toHaveBeenCalledTimes(1);
    setAppState('active');
    await loadMessages('c');
    expect(useChat.getState().byChat.c.at(-1)?.id).toBe(original.id);
    expect(mockStream).toHaveBeenCalledTimes(1);
  } finally { setAppState('active'); }
});

test('stopping a background reply releases protection without restarting it on return', async () => {
  let streaming!: () => void;
  const started = new Promise<void>((resolve) => { streaming = resolve; });
  mockStream.mockImplementationOnce(async function* (o: { signal: AbortSignal }) {
    yield { type: 'content', text: 'Partial' };
    setAppState('background');
    streaming();
    await new Promise<void>((_, reject) => o.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true }));
  });
  try {
    const { done } = await sendMessage({ chatId: 'c', text: 'Long reply' });
    await started;
    stop('c');
    await done;
    expect((await q.listMessages(mockDb, 'c')).at(-1)).toMatchObject({ status: 'stopped', content: 'Partial' });
    expect(mockReleaseBackground).toHaveBeenCalledTimes(1);
    setAppState('active');
    expect(mockStream).toHaveBeenCalledTimes(1);
  } finally { setAppState('active'); }
});
