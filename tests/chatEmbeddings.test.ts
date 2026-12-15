import { chatEmbeddings, cosine, normalizeVector } from '../src/lib/chatEmbeddings';

test('retrieval prefixes, ordered output and normalized 256D vectors match the deployed model contract', async () => {
  const fetchImpl = jest.fn(async () => ({ ok: true, json: async () => ({ data: [
    { index: 1, embedding: Array.from({ length: 768 }, (_, i) => i === 1 ? 2 : 0) },
    { index: 0, embedding: Array.from({ length: 768 }, (_, i) => i === 0 ? 4 : 0) },
  ] }) })) as unknown as typeof fetch;
  const client = chatEmbeddings('http://contract:9300/', fetchImpl);
  const vectors = await client.encode(['first', 'second'], 'document');
  const [url, options] = (fetchImpl as jest.Mock).mock.calls[0];
  expect(url).toBe('http://contract:9300/v1/embeddings');
  expect(JSON.parse(options.body).input).toEqual(['title: none | text: first', 'title: none | text: second']);
  expect(vectors.map((v) => v.length)).toEqual([256, 256]);
  expect(vectors[0][0]).toBe(1); expect(vectors[1][1]).toBe(1);
  expect(cosine(vectors[0], vectors[1])).toBe(0);
});

test('non-finite, zero, wrong-size and misindexed server responses cannot poison the index', async () => {
  for (const [i, data] of [
    [{ index: 0, embedding: [1, 0] }],
    [{ index: 0, embedding: Array(768).fill(0) }],
    [{ index: 0, embedding: Array(768).fill(null) }],
    [{ index: 1, embedding: Array(768).fill(1) }],
  ].entries()) {
    const fetchImpl = jest.fn(async () => ({ ok: true, json: async () => ({ data }) })) as unknown as typeof fetch;
    await expect(chatEmbeddings(`http://invalid${i}:11434`, fetchImpl).encode(['query'], 'query')).rejects.toThrow();
  }
  expect(() => normalizeVector([Infinity])).toThrow();
});

test('a failed endpoint is bypassed on following turns instead of imposing repeated delays', async () => {
  const fetchImpl = jest.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch;
  const client = chatEmbeddings('http://offline-test:11434', fetchImpl);
  await expect(client.encode(['hello'], 'query')).rejects.toThrow('offline');
  await expect(client.encode(['hello again'], 'query')).rejects.toThrow('offline');
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});

test('no embedding service configured means keyword-only recall without any request', async () => {
  const fetchImpl = jest.fn() as unknown as typeof fetch;
  await expect(chatEmbeddings('', fetchImpl).encode(['hello'], 'query')).rejects.toThrow('off');
  expect(fetchImpl).not.toHaveBeenCalled();
});
