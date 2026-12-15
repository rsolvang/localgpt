import { runTurn } from '../src/lib/agent';
import { fetchUrl, htmlToText } from '../src/lib/search';

const page = (body: string, type = 'text/html; charset=utf-8', status = 200) =>
  (async () => ({ ok: status < 400, status, headers: { get: () => type }, text: async () => body, json: async () => JSON.parse(body) })) as any;

test('htmlToText strips scripts/styles/tags and decodes entities', () => {
  const r = htmlToText(
    '<html><head><title>My &amp; Page</title><style>p{}</style></head><body><script>x()</script><h1>Hi</h1><p>a &lt;b&gt;  &#65;&#x42;</p><!-- c --><div>two<br>lines</div></body></html>',
  );
  expect(r.title).toBe('My & Page');
  expect(r.text).toBe('Hi\n\na <b> AB\n\ntwo\nlines');
});

test('direct fetch extracts text and title', async () => {
  const r = await fetchUrl('https://a.com/x', { provider: 'off', apiKey: '', fetchImpl: page('<title>T</title><p>hello</p>') });
  expect(r).toEqual({ title: 'T', url: 'https://a.com/x', text: 'hello' });
});

test('truncates long pages', async () => {
  const r = await fetchUrl('https://a.com', { provider: 'off', apiKey: '', fetchImpl: page('<p>' + 'x'.repeat(40000) + '</p>') });
  expect(r.text.length).toBeLessThan(15100);
  expect(r.text).toMatch(/\[truncated\]$/);
});

test('errors: bad url, http status, binary type, network', async () => {
  const cfg = { provider: 'off' as const, apiKey: '' };
  await expect(fetchUrl('ftp://x', cfg)).rejects.toThrow(/valid/);
  await expect(fetchUrl('https://a.com', { ...cfg, fetchImpl: page('', 'text/html', 404) })).rejects.toThrow(/HTTP 404/);
  await expect(fetchUrl('https://a.com', { ...cfg, fetchImpl: page('', 'image/png') })).rejects.toThrow(/image\/png/);
  await expect(fetchUrl('https://a.com', { ...cfg, fetchImpl: (async () => { throw new Error('x'); }) as any })).rejects.toThrow(/unreachable/);
});

test('uses the provider scrape endpoint when a key is set, falls back otherwise', async () => {
  const calls: string[] = [];
  const f: any = async (url: string, init: any) => {
    calls.push(url);
    if (url.includes('firecrawl')) return { ok: true, status: 200, json: async () => ({ data: { markdown: '# md', metadata: { title: 'FC' } } }) };
    return page('<p>direct</p>')();
  };
  expect(await fetchUrl('https://a.com', { provider: 'firecrawl', apiKey: 'k', fetchImpl: f })).toMatchObject({ title: 'FC', text: '# md' });
  expect(calls).toEqual(['https://api.firecrawl.dev/v1/scrape']);
  const bad: any = async (url: string) => (url.includes('exa.ai') ? { ok: false, status: 500 } : page('<p>direct</p>')());
  expect(await fetchUrl('https://a.com', { provider: 'exa', apiKey: 'k', fetchImpl: bad })).toMatchObject({ text: 'direct' });
});

test('agent: fetch_url adds a numbered source; errors go to the model', async () => {
  let i = 0;
  const rounds = [
    [{ type: 'tool_calls', calls: [{ id: 'a', type: 'function', function: { name: 'fetch_url', arguments: '{"url":"https://a.com"}' } }] }],
    [{ type: 'tool_calls', calls: [{ id: 'b', type: 'function', function: { name: 'fetch_url', arguments: '{"url":"https://bad.com"}' } }] }],
    [{ type: 'content', text: 'ok [1]' }],
  ];
  const seen: any[] = [];
  const stream = async function* (m: any, tools: any) {
    seen.push({ m: [...m], tools });
    yield* rounds[i++] as any;
  };
  const fetchU = async (url: string) => {
    if (url.includes('bad')) throw new Error('Page returned HTTP 404');
    return { title: 'A', url, text: 'body' };
  };
  const r = await runTurn({ messages: [], deps: { stream, search: null, fetchUrl: fetchU }, signal: new AbortController().signal, onUpdate: () => {} });
  expect(seen[0].tools.map((t: any) => t.function.name)).toEqual(['fetch_url']);
  expect(r.sources).toEqual([{ title: 'A', url: 'https://a.com', snippet: 'body' }]);
  expect(r.rounds[0].calls[0].result).toMatch(/^\[1\] A\nURL: https:\/\/a\.com\nbody/);
  expect(r.rounds[1].calls[0].result).toMatch(/Could not fetch https:\/\/bad\.com: Page returned HTTP 404/);
});
