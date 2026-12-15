import { buildApiMessages, fitDocument, systemPrompt, voiceSystemPrompt } from '../src/lib/context';

test('voice prompt: notes fenced first, rules last, a fixed reply for turns with no words', () => {
  const p = voiceSystemPrompt({ custom: '', date: new Date(2026, 10, 3), memories: ['Has a dog named Biscuit'], history: 'User: hi\nYou: hello' });
  expect(p).toContain('November 3, 2026');
  expect(p.startsWith('<notes>')).toBe(true);
  expect(p.indexOf('</notes>')).toBeLessThan(p.indexOf('Reply only to the words'));
  expect(p.trimEnd().endsWith(`Never describe the audio and never mention the notes.`)).toBe(true);
  expect(p).toContain(`"Sorry, I didn't catch that."`);
  expect(p).toContain('- Has a dog named Biscuit');
  const bare = voiceSystemPrompt({ custom: 'Be a pirate.', date: new Date(), memories: [], history: '' });
  expect(bare).toContain('<notes>\n(nothing yet)\n</notes>');
  expect(bare).toContain('Be a pirate.');
});

test('fitDocument keeps whole pages under budget', () => {
  const pages = ['a'.repeat(400), 'b'.repeat(400), 'c'.repeat(400)];
  const r = fitDocument(pages.join('\n\n'), pages, 220); // ~880 chars
  expect(r).toMatchObject({ truncated: true, includedPages: 2 });
  expect(r.text).toContain('[truncated: showed pages 1–2 of 3]');
  expect(r.text).not.toContain('ccc');
});

test('truncates over budget', () => {
  const r = fitDocument('x'.repeat(10000), null, 100);
  expect(r.truncated).toBe(true);
  expect(r.text.length).toBeLessThan(500);
});

test('fitDocument leaves small docs alone', () => {
  expect(fitDocument('hello', null, 100)).toEqual({ text: 'hello', truncated: false });
});

test('builds tool rounds and images', async () => {
  const msgs: any[] = [
    {
      id: '1', chatId: 'c', role: 'user', content: 'look', status: 'done', createdAt: 1,
      attachments: [
        { id: 'i', messageId: '1', kind: 'image', name: 'p.jpg', mime: 'image/jpeg', size: 1, uri: 'f' },
        { id: 'd', messageId: '1', kind: 'document', name: 'n.txt', mime: 'text/plain', size: 1, uri: 'g', text: 'DOC' },
      ],
    },
    {
      id: '2', chatId: 'c', role: 'assistant', content: 'ans', status: 'done', createdAt: 2,
      rounds: [{ calls: [{ id: 'k', name: 'web_search', args: '{"query":"q"}', result: 'R' }] }],
    },
    { id: '3', chatId: 'c', role: 'assistant', content: '', status: 'error', createdAt: 3 },
  ];
  const out = await buildApiMessages({ system: 'S', history: msgs, readImage: async () => 'data:image/jpeg;base64,AA' });
  expect(out.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'assistant']);
  expect((out[1] as any).content[0].text).toBe('<document name="n.txt">\nDOC\n</document>\n\nlook');
  expect((out[1] as any).content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AA' } });
  expect(out[2]).toEqual({ role: 'assistant', content: null, tool_calls: [{ id: 'k', type: 'function', function: { name: 'web_search', arguments: '{"query":"q"}' } }] });
  expect(out[3]).toEqual({ role: 'tool', tool_call_id: 'k', content: 'R' });
});

test('user message without images is a plain string', async () => {
  const out = await buildApiMessages({ system: 'S', history: [{ id: '1', chatId: 'c', role: 'user', content: 'hi', status: 'done', createdAt: 1 }], readImage: async () => '' });
  expect(out[1]).toEqual({ role: 'user', content: 'hi' });
});

test('system prompt mentions date and search', () => {
  const p = systemPrompt({ custom: '', date: new Date('2026-10-09T12:00:00'), searchEnabled: true, call: false });
  expect(p).toMatch(/October 9, 2026/);
  expect(p).toMatch(/web_search/);
});

test('browse prompt: used unasked for the user\'s specifics on live sites, with their details in the task', () => {
  const p = systemPrompt({ custom: '', date: new Date(), searchEnabled: true, browseEnabled: true, call: false });
  expect(p).toMatch(/browse tool/);
  expect(p).toMatch(/without being asked/);
  expect(p).toMatch(/prices, availability or quotes/);
  expect(p).toMatch(/filling in any form/);
  expect(p).toMatch(/browse instead of web_search/);
  expect(p).toMatch(/web_search or fetch_url for general facts/);
  expect(p).toMatch(/every detail you know.*what you know about the user/);
  expect(p).toMatch(/ask the user first only for a required detail that can't reasonably be defaulted/);
  expect(systemPrompt({ custom: '', date: new Date(), searchEnabled: true, call: false })).not.toMatch(/browse/);
});

test('call prompt asks for spoken style and custom prompt wins', () => {
  const p = systemPrompt({ custom: 'Be terse.', date: new Date(), searchEnabled: false, call: true });
  expect(p.startsWith('Be terse.')).toBe(true);
  expect(p).toMatch(/voice conversation/);
  expect(p).not.toMatch(/web_search/);
});

const u = (id: string, content: string, attachments: any[] = []): any => ({ id, chatId: 'c', role: 'user', content, status: 'done', createdAt: +id, attachments });
const a = (id: string, content: string): any => ({ id, chatId: 'c', role: 'assistant', content, status: 'done', createdAt: +id });
const doc = (name: string, chars: number) => ({ id: name, messageId: 'x', kind: 'document', name, mime: 'text/plain', size: 1, uri: 'f', text: 'D'.repeat(chars) });
const textOf = (m: any) => (typeof m.content === 'string' ? m.content : m.content.map((p: any) => p.text ?? '[img]').join(' '));

test('within budget nothing is trimmed', async () => {
  const out = await buildApiMessages({ system: 'S', history: [u('1', 'hi', [doc('a.txt', 400)]), a('2', 'yo')], readImage: async () => 'data:', nCtx: 8192 });
  expect(textOf(out[1])).toContain('D'.repeat(400));
});

test('long saved transcripts are fitted for a reply without changing the searchable original', async () => {
  const transcript = doc('walk.txt', 40000);
  const out = await buildApiMessages({ system: 'S', history: [u('1', 'help with my walk', [transcript])], readImage: async () => '', nCtx: 2048 });
  expect(textOf(out[1])).toContain('[truncated]');
  expect(textOf(out[1]).length).toBeLessThan(4500);
  expect(transcript.text).toHaveLength(40000);
});

test('older document text is replaced by a placeholder when the chat outgrows the context', async () => {
  // nCtx 4000 → ~3200 token budget ≈ 12800 chars; two 8000-char docs don't fit
  const history = [u('1', 'first', [doc('old.txt', 8000)]), a('2', 'ok'), u('3', 'second', [doc('new.txt', 8000)])];
  const out = await buildApiMessages({ system: 'S', history, readImage: async () => 'data:', nCtx: 4000 });
  expect(textOf(out[1])).toContain('[document omitted: old.txt]');
  expect(textOf(out.at(-1))).toContain('D'.repeat(8000));
});

test('older images are dropped before newer ones', async () => {
  const img = { id: 'i', messageId: 'x', kind: 'image', name: 'p.jpg', mime: 'image/jpeg', size: 1, uri: 'f' };
  const history = [u('1', 'look', [img, img, img]), a('2', 'nice'), u('3', 'and this', [img])];
  const readImage = jest.fn(async () => 'data:');
  const out = await buildApiMessages({ system: 'S', history, readImage, nCtx: 3000 });
  expect(textOf(out[1])).toContain('[image omitted]');
  expect(Array.isArray(out.at(-1)!.content)).toBe(true);
  expect(readImage).toHaveBeenCalledTimes(1);
});

test('when even trimmed history overflows, the oldest turns are dropped but the latest message stays', async () => {
  const history = [u('1', 'x'.repeat(20000)), a('2', 'y'.repeat(20000)), u('3', 'latest')];
  const out = await buildApiMessages({ system: 'S', history, readImage: async () => 'data:', nCtx: 4000 });
  expect(out.map((m) => m.role)).toEqual(['system', 'user']);
  expect(out[1].content).toBe('latest');
});
