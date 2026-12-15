import type { Attachment, Message } from '../src/lib/db';
import { buildMessages, fingerprint, shareable } from '../src/lib/share';

const msg = (p: Partial<Message>): Message => ({ id: Math.random().toString(36).slice(2), chatId: 'c', role: 'user', content: '', status: 'done', createdAt: 0, ...p });
const att = (p: Partial<Attachment>): Attachment => ({ id: 'a', messageId: 'm', kind: 'image', name: 'x.jpg', mime: 'image/jpeg', size: 10, uri: 'file:///x.jpg', ...p });
const img = async (a: Attachment) => ({ data: 'AAAA', mime: 'image/jpeg', name: a.name });

test('only finished messages are shared', () => {
  const ms = [
    msg({ content: 'hi' }),
    msg({ role: 'assistant', content: '', status: 'error', error: 'boom' }),
    msg({ content: 'later', status: 'queued' }),
    msg({ role: 'assistant', content: 'partial', status: 'streaming' }),
    msg({ role: 'assistant', content: 'cut off', status: 'stopped' }),
    msg({ attachments: [att({})] }),
  ];
  expect(shareable(ms).map((m) => m.content)).toEqual(['hi', 'cut off', '']);
});

test('citations link straight to their sources', async () => {
  const [m] = await buildMessages(
    [msg({ role: 'assistant', content: 'Fast [1] and [3].', sources: [{ title: 'W', url: 'https://w.org/a b', snippet: 's' }] })],
    img,
  );
  expect(m.content).toContain('](<https://w.org/a%20b>)');
  expect(m.content).toContain('[3]');
  expect(m.sources).toEqual([{ title: 'W', url: 'https://w.org/a b' }]);
});

test('document text, thinking and tool calls stay on the phone', async () => {
  const [u, a] = await buildMessages(
    [
      msg({ content: 'read this', attachments: [att({ kind: 'document', name: 'secret.pdf', size: 99, text: 'TOP SECRET' })] }),
      msg({ role: 'assistant', content: 'ok', reasoning: 'hmm private', rounds: [{ calls: [{ id: '1', name: 'web_search', args: '{}', result: 'r' }] }] }),
    ],
    img,
  );
  expect(u).toEqual({ role: 'user', content: 'read this', images: undefined, files: [{ name: 'secret.pdf', size: 99 }] });
  expect(JSON.stringify([u, a])).not.toMatch(/TOP SECRET|private|web_search/);
});

test('reply images keep their place in the text', async () => {
  const [m] = await buildMessages([msg({ role: 'assistant', content: 'Here it is:   Enjoy!', attachments: [att({ meta: { at: 11 } })] })], img);
  expect(m.content).toBe('Here it is:\n\nEnjoy!');
  expect(m.at).toBe('Here it is:'.length);
  expect(m.images).toHaveLength(1);
});

test('missing image files are skipped', async () => {
  const [m] = await buildMessages([msg({ content: 'pic', attachments: [att({})] })], async () => null);
  expect(m.images).toBeUndefined();
});

test('fingerprint changes with new or edited messages only', () => {
  const a = msg({ id: '1', content: 'hi' });
  const b = msg({ id: '2', role: 'assistant', content: 'hello' });
  const f = fingerprint([a, b]);
  expect(fingerprint([a, b])).toBe(f);
  expect(fingerprint([a, b, msg({ content: 'x', status: 'queued' })])).toBe(f);
  expect(fingerprint([a, { ...b, content: 'hello!' }])).not.toBe(f);
  expect(fingerprint([a, b, msg({ id: '3', content: 'more' })])).not.toBe(f);
});
