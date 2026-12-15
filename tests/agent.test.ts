import { createTurnPainter, runTurn } from '../src/lib/agent';

test('both chat adapters paint the first token and phase changes immediately while throttling repeated text', () => {
  const paint = createTurnPainter();
  expect(paint('waiting', 1)).toBe(true);
  expect(paint('writing', 2)).toBe(true);
  expect(paint('writing', 3)).toBe(false);
  expect(paint('writing', 52)).toBe(true);
  expect(paint('browsing', 53)).toBe(true);
  expect(paint('browsing', 54)).toBe(true);
  expect(paint('imaging', 55)).toBe(true);
  expect(paint('imaging', 56)).toBe(true);
});

function scripted(...rounds: any[][]) {
  let i = 0;
  const seen: any[] = [];
  const stream = async function* (msgs: any, tools: any) {
    seen.push({ msgs: [...msgs], tools });
    for (const e of rounds[i++] ?? []) {
      if (e instanceof Error) throw e;
      yield e;
    }
  };
  return { stream, seen };
}
const done = { type: 'done', finishReason: 'stop' };
const ac = () => new AbortController();
const noop = () => {};
const call = (q: string, id: string) => ({ type: 'tool_calls', calls: [{ id, type: 'function', function: { name: 'web_search', arguments: JSON.stringify({ query: q }) } }] });

test('plain answer', async () => {
  const { stream } = scripted([{ type: 'content', text: 'Hi' }, done]);
  const r = await runTurn({ messages: [], deps: { stream, search: null }, signal: ac().signal, onUpdate: noop });
  expect(r).toMatchObject({ status: 'done', content: 'Hi', rounds: [] });
});

test('no search configured: tools not offered', async () => {
  const { stream, seen } = scripted([{ type: 'content', text: 'Hi' }, done]);
  await runTurn({ messages: [], deps: { stream, search: null }, signal: ac().signal, onUpdate: noop });
  expect(seen[0].tools).toBeUndefined();
});

test('model-initiated search round with renumbered sources', async () => {
  const { stream, seen } = scripted([call('a', 'x'), done], [call('b', 'y'), done], [{ type: 'content', text: 'ans [3]' }, done]);
  const search = async (q: string) => [
    { title: q + '1', url: 'https://' + q + '1', snippet: '' },
    { title: q + '2', url: 'https://' + q + '2', snippet: '' },
  ];
  const phases: string[] = [];
  const r = await runTurn({ messages: [], deps: { stream, search }, signal: ac().signal, onUpdate: (u) => phases.push(u.phase) });
  expect(r.sources.map((s) => s.title)).toEqual(['a1', 'a2', 'b1', 'b2']);
  expect(r.rounds).toHaveLength(2);
  expect(r.rounds[1].calls[0].result).toMatch(/^\[3\] b1/);
  expect(phases).toContain('searching');
  expect(seen[2].msgs.filter((m: any) => m.role === 'tool')).toHaveLength(2);
});

test('forced search runs before first stream', async () => {
  const { stream, seen } = scripted([{ type: 'content', text: 'ok' }, done]);
  const r = await runTurn({
    messages: [{ role: 'user', content: 'q' }],
    forceSearchQuery: 'weather',
    deps: { stream, search: async () => [{ title: 't', url: 'u', snippet: 's' }] },
    signal: ac().signal,
    onUpdate: noop,
  });
  expect(seen[0].msgs.at(-1).role).toBe('tool');
  expect(r.rounds[0].calls[0].id).toBe('forced_0');
});

test('stops after 6 tool rounds: omits tools and tells model to answer', async () => {
  let n = 0;
  const c = () => call('q' + n, 'z' + n++);
  const { stream, seen } = scripted(...Array.from({ length: 6 }, () => [c(), done]), [{ type: 'content', text: 'fin' }, done]);
  const r = await runTurn({ messages: [], deps: { stream, search: async () => [] }, signal: ac().signal, onUpdate: noop });
  expect(seen[5].tools).toBeDefined();
  expect(seen[6].tools).toBeUndefined();
  expect(seen[6].msgs.at(-1)).toEqual({ role: 'user', content: 'Search limit reached — answer now using the results above.' }); // Qwen templates reject non-leading system messages
  expect(r.content).toBe('fin');
  expect(r.rounds).toHaveLength(6);
});

test('repeated query is not searched again', async () => {
  const { stream } = scripted([call('Paris weather', 'a'), done], [call('  paris   WEATHER ', 'b'), done], [{ type: 'content', text: 'ok' }, done]);
  const qs: string[] = [];
  const r = await runTurn({
    messages: [],
    deps: { stream, search: async (q) => { qs.push(q); return []; } },
    signal: ac().signal,
    onUpdate: noop,
  });
  expect(qs).toEqual(['Paris weather']);
  expect(r.rounds[1].calls[0].result).toMatch(/^Already searched/);
});

test('tolerates malformed tool arguments', async () => {
  const { stream } = scripted(
    [{ type: 'tool_calls', calls: [{ id: 'z', type: 'function', function: { name: 'web_search', arguments: '{"query": "paris weath' } }] }, done],
    [{ type: 'content', text: 'k' }, done],
  );
  const qs: string[] = [];
  const r = await runTurn({ messages: [], deps: { stream, search: async (q) => { qs.push(q); return []; } }, signal: ac().signal, onUpdate: noop });
  expect(qs[0]).toBe('paris weath');
  expect(r.status).toBe('done');
});

test('search failure is reported to the model, not fatal', async () => {
  const { stream } = scripted([call('x', 'a'), done], [{ type: 'content', text: 'sorry' }, done]);
  const r = await runTurn({
    messages: [],
    deps: { stream, search: async () => { throw new Error('HTTP 500'); } },
    signal: ac().signal,
    onUpdate: noop,
  });
  expect(r.status).toBe('done');
  expect(r.rounds[0].calls[0].result).toBe('Search failed: HTTP 500');
});

test('marks error and keeps partial', async () => {
  const err = Object.assign(new Error('Connection lost'), { network: true });
  const { stream } = scripted([{ type: 'content', text: 'part' }, err]);
  const r = await runTurn({ messages: [], deps: { stream, search: null }, signal: ac().signal, onUpdate: noop });
  expect(r).toMatchObject({ status: 'error', content: 'part', errorKind: 'network', error: 'Connection lost' });
});

test('abort marks stopped', async () => {
  const c = ac();
  const stream = async function* () {
    yield { type: 'content', text: 'a' } as any;
    c.abort();
    throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
  };
  const r = await runTurn({ messages: [], deps: { stream, search: null }, signal: c.signal, onUpdate: noop });
  expect(r).toMatchObject({ status: 'stopped', content: 'a' });
});

test('records thinking duration and tokens/s', async () => {
  let t = 0;
  const now = () => (t += 1000);
  const { stream } = scripted([{ type: 'reasoning', text: 'r' }, { type: 'reasoning', text: 's' }, { type: 'content', text: 'c' }, { type: 'done', finishReason: 'stop', tokensPerSec: 42 }]);
  const r = await runTurn({ messages: [], deps: { stream, search: null, now }, signal: ac().signal, onUpdate: noop });
  expect(r.reasoning).toBe('rs');
  expect(r.thinkMs).toBeGreaterThan(0);
  expect(r.tps).toBe(42);
});

test('text before a tool call and after are separated by a blank line', async () => {
  const { stream } = scripted([{ type: 'content', text: 'Let me check.' }, call('x', 'a'), done], [{ type: 'content', text: 'Found it.' }, done]);
  const r = await runTurn({ messages: [], deps: { stream, search: async () => [] }, signal: ac().signal, onUpdate: noop });
  expect(r.content).toBe('Let me check.\n\nFound it.');
});

test('a model that keeps calling tools past the cap ends with an explicit error, not a blank reply', async () => {
  let n = 0;
  const c = () => call('q' + n, 'z' + n++);
  const { stream } = scripted(...Array.from({ length: 7 }, () => [c(), done]));
  const r = await runTurn({ messages: [], deps: { stream, search: async () => [] }, signal: ac().signal, onUpdate: noop });
  expect(r.status).toBe('error');
  expect(r.error).toMatch(/answer/i);
});

test('an empty reply with no tool calls is an error too', async () => {
  const { stream } = scripted([done]);
  const r = await runTurn({ messages: [], deps: { stream, search: null }, signal: ac().signal, onUpdate: noop });
  expect(r).toMatchObject({ status: 'error' });
});

const imgCall = (args: object, id = 'g') => ({ type: 'tool_calls', calls: [{ id, type: 'function', function: { name: 'generate_image', arguments: JSON.stringify(args) } }] });
const fakeImage = { id: 'img', messageId: 'm', kind: 'image' as const, name: 'i.png', mime: 'image/png', size: 1, uri: 'file:///i.png', width: 1024, height: 1024 };

test('forced image: first round requires generate_image, later rounds do not', async () => {
  const opts: any[] = [];
  const { stream: base, seen } = scripted([imgCall({ prompt: 'a fox', aspect: 'portrait' }), done], [{ type: 'content', text: 'Here it is.' }, done]);
  const stream = (m: any, t: any, s: any, o: any) => (opts.push(o), base(m, t));
  const jobs: any[] = [];
  const image = jest.fn(async (_a: any, _s: any, onProgress: any) => {
    onProgress({ stage: 'creating', step: 4, steps: 8, preview: 'data:x' });
    return fakeImage;
  });
  const r = await runTurn({
    messages: [{ role: 'user', content: 'fox' }],
    forceImage: true,
    deps: { stream, search: null, image },
    signal: ac().signal,
    onUpdate: (u) => u.imageJob && jobs.push(u.imageJob),
  });
  expect(seen[0].tools.map((t: any) => t.function.name)).toEqual(['generate_image']);
  expect(opts[0]).toEqual({ toolChoice: 'required' });
  expect(opts[1]).toBeUndefined();
  expect(image.mock.calls[0][0]).toEqual({ prompt: 'a fox', aspect: 'portrait' });
  expect(jobs.at(-1)).toMatchObject({ prompt: 'a fox', aspect: 'portrait', stage: 'creating', step: 4, preview: 'data:x' });
  expect(r).toMatchObject({ status: 'done', images: [fakeImage], content: 'Here it is.' });
  expect(r.imageJob).toBeUndefined();
});

test('an image with no text is still a finished reply', async () => {
  const { stream } = scripted([imgCall({ prompt: 'x' }), done], [done]);
  const r = await runTurn({ messages: [], deps: { stream, search: null, image: async () => fakeImage }, signal: ac().signal, onUpdate: noop });
  expect(r).toMatchObject({ status: 'done', images: [fakeImage] });
});

test('a failed image is reported to the model instead of ending the turn', async () => {
  const { stream, seen } = scripted([imgCall({ prompt: 'x' }), done], [{ type: 'content', text: 'Sorry, it failed.' }, done]);
  const image = async () => {
    throw new Error('ComfyUI rejected the job (HTTP 500)');
  };
  const r = await runTurn({ messages: [], deps: { stream, search: null, image }, signal: ac().signal, onUpdate: noop });
  expect(r.status).toBe('done');
  expect(seen[1].msgs.at(-1).content).toMatch(/^ComfyUI rejected the job \(HTTP 500\)/);
});

test('both tools are offered when search and images are on', async () => {
  const { stream, seen } = scripted([{ type: 'content', text: 'Hi' }, done]);
  await runTurn({ messages: [], deps: { stream, search: async () => [], image: async () => fakeImage }, signal: ac().signal, onUpdate: noop });
  expect(seen[0].tools.map((t: any) => t.function.name)).toEqual(['web_search', 'generate_image']);
});

test('an image remembers where it appeared in the reply text', async () => {
  const { stream } = scripted([{ type: 'content', text: 'Drawing it now.' }, imgCall({ prompt: 'x' }), done], [{ type: 'content', text: 'Done!' }, done]);
  const r = await runTurn({ messages: [], deps: { stream, search: null, image: async () => fakeImage }, signal: ac().signal, onUpdate: noop });
  expect(r.content).toBe('Drawing it now.\n\nDone!');
  expect(r.images[0].meta?.at).toBe('Drawing it now.'.length);
});

const browseCall = (args: object) => ({ type: 'tool_calls', calls: [{ id: 'b', type: 'function', function: { name: 'browse', arguments: JSON.stringify(args) } }] });
const shot = { ...fakeImage, id: 'shot', meta: { browse: { task: 't', status: 'done', steps: ['Open'] } } };

test('browse: live job while running, then its result to the model and the screenshot in the reply', async () => {
  const { stream, seen } = scripted([{ type: 'content', text: 'On it.' }, browseCall({ task: 'find x', url: 'https://a.com' }), done], [{ type: 'content', text: 'Found it.' }, done]);
  const phases: string[] = [];
  const jobs: any[] = [];
  const browse = jest.fn(async (_a: any, _s: any, onProgress: any) => {
    onProgress({ base: 'http://b', id: 'r1', task: 'find x', status: 'running', steps: [{ n: 1, action: 'click', text: 'Open menu' }] });
    return { result: 'Browser task finished. Result: x', shot };
  });
  const r = await runTurn({
    messages: [],
    deps: { stream, search: null, browse },
    signal: ac().signal,
    onUpdate: (u) => (phases.push(u.phase), u.browseJob && jobs.push(u.browseJob)),
  });
  expect(seen[0].tools.map((t: any) => t.function.name)).toEqual(['browse']);
  expect(browse.mock.calls[0][0]).toEqual({ task: 'find x', url: 'https://a.com' });
  expect(phases).toContain('browsing');
  expect(jobs[0]).toMatchObject({ status: 'starting', task: 'find x' });
  expect(jobs.at(-1)).toMatchObject({ id: 'r1', steps: [{ text: 'Open menu' }] });
  expect(seen[1].msgs.at(-1)).toMatchObject({ role: 'tool', content: 'Browser task finished. Result: x' });
  expect(r).toMatchObject({ status: 'done', content: 'On it.\n\nFound it.' });
  expect(r.images[0].meta).toMatchObject({ at: 'On it.'.length, browse: { task: 't' } });
  expect(r.browseJob).toBeUndefined();
});

test('browse: an unreachable agent is reported to the model', async () => {
  const { stream, seen } = scripted([browseCall({ task: 'x' }), done], [{ type: 'content', text: 'It failed.' }, done]);
  const browse = async () => {
    throw new Error("Can't reach the browser agent");
  };
  const r = await runTurn({ messages: [], deps: { stream, search: null, browse }, signal: ac().signal, onUpdate: noop });
  expect(r.status).toBe('done');
  expect(seen[1].msgs.at(-1).content).toMatch(/^Can't reach the browser agent\. Tell the user/);
});

test('exposes the running tool call live, then records its time and failure', async () => {
  const { stream } = scripted([call('a', 'x'), done], [{ type: 'content', text: 'ok' }, done]);
  let t = 0;
  const live: any[] = [];
  const r = await runTurn({
    messages: [],
    deps: { stream, search: async () => { t += 250; throw new Error('HTTP 500'); }, now: () => t },
    signal: ac().signal,
    onUpdate: (u) => u.liveCalls && live.push(u.liveCalls),
  });
  expect(live[0]).toEqual([{ id: 'x', name: 'web_search', args: JSON.stringify({ query: 'a' }) }]);
  expect(r.rounds[0].calls[0]).toMatchObject({ id: 'x', error: true, ms: 250 });
  expect(r.liveCalls).toBeUndefined();
});
