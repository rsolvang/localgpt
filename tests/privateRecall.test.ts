import { PrivateRecall } from '../src/lib/privateRecall';
import type { PrivateEntry } from '../src/lib/privateVault';
import type { Embeddings } from '../src/lib/chatEmbeddings';

const entries: PrivateEntry[] = [
  { id: 'old', kind: 'chat', title: 'Old', text: '', references: [], updatedAt: 1, messages: [{ role: 'user', content: 'I decided to pitch investors.' }, { role: 'assistant', content: 'You could also crowdfund.' }] },
  { id: 'now', kind: 'chat', title: 'Current', text: '', references: [], updatedAt: 2, messages: [{ role: 'user', content: 'Current capital question' }] },
];

test('private paraphrase retrieval is session-only, excludes the active chat, and preserves speaker provenance', async () => {
  const encode = jest.fn(async (texts: string[], kind: string) => texts.map((text) => kind === 'query' || text.includes('investors') ? [1, 0] : [0, 1]));
  const embeddings: Embeddings = { key: 'model', encode };
  const index = new PrivateRecall();
  const input = JSON.stringify(entries);
  const hits = await index.retrieve(entries, 'now', 'Seeking capital', embeddings, new AbortController().signal, () => true);
  expect(hits).toEqual([expect.objectContaining({ id: 'old', text: expect.stringContaining('user said') })]);
  expect(JSON.stringify(entries)).toBe(input);
  const calls = encode.mock.calls.length;
  await index.retrieve(entries, 'now', 'Seeking capital', embeddings, new AbortController().signal, () => true);
  expect(encode.mock.calls.length).toBe(calls + 1); // Query only; no repeated document embeddings.
  index.clear();
  await index.retrieve(entries, 'now', 'Seeking capital', embeddings, new AbortController().signal, () => true);
  expect(encode.mock.calls.length).toBe(calls + 3);
});

test('a locked session never submits private text or returns a late private result', async () => {
  let valid = false;
  const encode = jest.fn(async (texts: string[]) => texts.map(() => [1, 0]));
  const embeddings: Embeddings = { key: 'model', encode };
  const index = new PrivateRecall();
  expect(await index.retrieve(entries, 'now', 'investors', embeddings, new AbortController().signal, () => valid)).toEqual([]);
  expect(encode).not.toHaveBeenCalled();
  valid = true;
  encode.mockImplementationOnce(async () => [[1, 0]]).mockImplementationOnce(async () => {
    valid = false; index.clear(); return [[1, 0], [0, 1]];
  });
  expect(await index.retrieve(entries, 'now', 'investors', embeddings, new AbortController().signal, () => valid)).toEqual([]);
});

test('private-only recall includes uploaded document text with its source name', async () => {
  const document: PrivateEntry = { ...entries[0], messages: [{ role: 'user', content: '', attachments: [{ id: 'file', messageId: 'doc', kind: 'document', name: 'notes.txt', mime: 'text/plain', size: 32, uri: 'file:///private/notes.txt', text: 'The lighthouse deadline is Thursday.' }] }] };
  const embeddings: Embeddings = { key: 'offline', encode: async () => { throw new Error('offline'); } };
  const hits = await new PrivateRecall().retrieve([document, entries[1]], 'now', 'lighthouse deadline', embeddings, new AbortController().signal, () => true);
  expect(hits[0].text).toContain('notes.txt'); expect(hits[0].text).toContain('Thursday');
});
