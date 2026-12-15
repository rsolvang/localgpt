import { prettyModel, streamChat } from '../src/lib/llm';

jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));

const enc = new TextEncoder();
const fakeFetch = (chunks: string[], status = 200) =>
  (async () => ({
    ok: status < 400,
    status,
    text: async () => 'boom',
    body: {
      getReader() {
        let i = 0;
        return {
          read: async () => (i < chunks.length ? { done: false, value: enc.encode(chunks[i++]) } : { done: true, value: undefined }),
          cancel: async () => {},
        };
      },
    },
  })) as any;
const ev = (o: object) => `data: ${JSON.stringify({ choices: [{ delta: o, finish_reason: null }] })}\n\n`;
async function all(g: AsyncGenerator<any>) {
  const out = [];
  for await (const e of g) out.push(e);
  return out;
}

test('streams content and reasoning_content', async () => {
  const out = await all(
    streamChat({ baseUrl: 'http://x', messages: [], fetchImpl: fakeFetch([ev({ reasoning_content: 'hm' }), ev({ content: 'Hi' }), 'data: [DONE]\n\n']) }),
  );
  expect(out.filter((e) => e.type !== 'done')).toEqual([
    { type: 'reasoning', text: 'hm' },
    { type: 'content', text: 'Hi' },
  ]);
});

test('splits inline <think> when server does not', async () => {
  const out = await all(streamChat({ baseUrl: 'http://x', messages: [], fetchImpl: fakeFetch([ev({ content: '<think>a</think>b' }), 'data: [DONE]\n\n']) }));
  expect(out.slice(0, 2)).toEqual([
    { type: 'reasoning', text: 'a' },
    { type: 'content', text: 'b' },
  ]);
});

test('assembles tool call deltas', async () => {
  const tc = (o: object) => ev({ tool_calls: [o] });
  const out = await all(
    streamChat({
      baseUrl: 'http://x',
      messages: [],
      fetchImpl: fakeFetch([
        tc({ index: 0, id: 'c1', type: 'function', function: { name: 'web_search', arguments: '{"que' } }),
        tc({ index: 0, function: { arguments: 'ry":"x"}' } }),
        'data: [DONE]\n\n',
      ]),
    }),
  );
  expect(out.find((e) => e.type === 'tool_calls')).toEqual({
    type: 'tool_calls',
    calls: [{ id: 'c1', type: 'function', function: { name: 'web_search', arguments: '{"query":"x"}' } }],
  });
});

test('http error raises LlmError with server message', async () => {
  await expect(all(streamChat({ baseUrl: 'http://x', messages: [], fetchImpl: fakeFetch([], 500) }))).rejects.toMatchObject({
    status: 500,
    message: expect.stringContaining('boom'),
  });
});

test('network failure is flagged', async () => {
  const f = (async () => {
    throw new TypeError('Network request failed');
  }) as any;
  await expect(all(streamChat({ baseUrl: 'http://x', messages: [], fetchImpl: f }))).rejects.toMatchObject({ network: true });
});

test('done carries finish reason and tokens/s', async () => {
  const out = await all(
    streamChat({
      baseUrl: 'http://x',
      messages: [],
      fetchImpl: fakeFetch([
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], timings: { predicted_per_second: 99.5 } })}\n\n`,
        'data: [DONE]\n\n',
      ]),
    }),
  );
  expect(out.at(-1)).toEqual({ type: 'done', finishReason: 'stop', tokensPerSec: 99.5 });
});

test('prettyModel', () => {
  expect(prettyModel('/models/Qwen3.8-27B-UD-Q4_K_XL.gguf')).toBe('Qwen3.8 27B');
  expect(prettyModel('llama3')).toBe('llama3');
});

const abortable = (signal?: AbortSignal) =>
  new Promise((_, rej) => signal?.addEventListener('abort', () => rej(Object.assign(new Error('Aborted'), { name: 'AbortError' }))));

test('connect timeout: a server that never answers becomes a network error', async () => {
  const f = ((_: string, init: any) => abortable(init.signal)) as any;
  await expect(all(streamChat({ baseUrl: 'http://x', messages: [], fetchImpl: f, connectTimeoutMs: 30 }))).rejects.toMatchObject({ network: true });
});

test('idle timeout: a stream that goes silent mid-reply becomes a network error', async () => {
  let sig: AbortSignal | undefined;
  const f = (async (_: string, init: any) => {
    sig = init.signal;
    let first = true;
    return {
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: () => (first ? ((first = false), Promise.resolve({ done: false, value: enc.encode(ev({ content: 'Hi' })) })) : abortable(sig)),
          cancel: async () => {},
        }),
      },
    };
  }) as any;
  const got: any[] = [];
  await expect(
    (async () => {
      for await (const e of streamChat({ baseUrl: 'http://x', messages: [], fetchImpl: f, idleTimeoutMs: 30 })) got.push(e);
    })(),
  ).rejects.toMatchObject({ network: true });
  expect(got).toEqual([{ type: 'content', text: 'Hi' }]);
});

test('caller abort is still reported as an abort, not a timeout', async () => {
  const c = new AbortController();
  const f = ((_: string, init: any) => abortable(init.signal)) as any;
  const p = all(streamChat({ baseUrl: 'http://x', messages: [], fetchImpl: f, signal: c.signal, connectTimeoutMs: 5000 }));
  c.abort();
  await expect(p).rejects.toMatchObject({ name: 'AbortError' });
});

test('a successful stream marks the server reachable', async () => {
  const { onServerReachable } = require('../src/lib/reachability');
  const seen: string[] = [];
  onServerReachable((u: string) => seen.push(u));
  await all(streamChat({ baseUrl: 'http://x', messages: [], fetchImpl: fakeFetch([ev({ content: 'Hi' }), 'data: [DONE]\n\n']) }));
  expect(seen).toEqual(['http://x']);
  seen.length = 0;
  await expect(all(streamChat({ baseUrl: 'http://x', messages: [], fetchImpl: fakeFetch([], 500) }))).rejects.toBeTruthy();
  expect(seen).toEqual([]);
});
