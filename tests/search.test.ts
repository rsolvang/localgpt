import { hostOf, linkCitations } from '../src/lib/citations';
import { formatForModel, webSearch } from '../src/lib/search';

const json = (body: any, status = 200) => {
  const f: any = async (url: string, init: any) => {
    f.last = { url, init };
    return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
  };
  return f;
};

test('exa request shape and mapping', async () => {
  const f = json({ results: [{ title: 'A', url: 'https://a.com', text: 'body a', highlights: ['hi a'] }] });
  const r = await webSearch('q', { provider: 'exa', apiKey: 'k', fetchImpl: f });
  expect(f.last.url).toBe('https://api.exa.ai/search');
  expect(f.last.init.headers['x-api-key']).toBe('k');
  expect(JSON.parse(f.last.init.body)).toMatchObject({ query: 'q', numResults: 6, contents: { text: { maxCharacters: 3000 } } });
  expect(r).toEqual([{ title: 'A', url: 'https://a.com', snippet: 'body a' }]);
});

test('firecrawl request shape and mapping', async () => {
  const f = json({ success: true, data: [{ title: 'B', url: 'https://b.com', description: 'd', markdown: '# md' }] });
  const r = await webSearch('q', { provider: 'firecrawl', apiKey: 'k', fetchImpl: f });
  expect(f.last.url).toBe('https://api.firecrawl.dev/v1/search');
  expect(f.last.init.headers.Authorization).toBe('Bearer k');
  expect(r[0]).toEqual({ title: 'B', url: 'https://b.com', snippet: '# md' });
});

test('linkup request shape, flash depth in calls, drops images', async () => {
  const f = json({ results: [{ type: 'text', name: 'C', url: 'https://c.com', content: 'body c', favicon: '' }, { type: 'image', name: 'i', url: 'https://i.png' }] });
  const r = await webSearch('q', { provider: 'linkup', apiKey: 'k', fetchImpl: f });
  expect(f.last.url).toBe('https://api.linkup.so/v1/search');
  expect(f.last.init.headers.Authorization).toBe('Bearer k');
  expect(JSON.parse(f.last.init.body)).toMatchObject({ q: 'q', depth: 'standard', outputType: 'searchResults' });
  expect(r).toEqual([{ title: 'C', url: 'https://c.com', snippet: 'body c' }]);
  await webSearch('q', { provider: 'linkup', apiKey: 'k', fast: true, fetchImpl: f });
  expect(JSON.parse(f.last.init.body).depth).toBe('flash');
});

test('missing key', async () => {
  await expect(webSearch('q', { provider: 'exa', apiKey: '' })).rejects.toMatchObject({ kind: 'no_key' });
});

test('http failure', async () => {
  await expect(webSearch('q', { provider: 'exa', apiKey: 'k', fetchImpl: json({}, 401) })).rejects.toMatchObject({ kind: 'http' });
});

test('formatForModel numbers and trims', () => {
  const out = formatForModel('q', [{ title: 'A', url: 'u', snippet: 'x'.repeat(5000) }]);
  expect(out).toMatch(/^\[1\] A\nURL: u\n/m);
  expect(out.length).toBeLessThan(2600);
});

test('formatForModel with no results', () => {
  expect(formatForModel('q', [])).toBe('No results for "q".');
});

test('linkCitations', () => {
  expect(linkCitations('See [1] and [3][2]. `[1]` [x](y)', 2)).toBe('See \u200A[\u2009¹\u2009](cite:1) and [3]\u200A[\u2009²\u2009](cite:2). `[1]` [x](y)');
});

test('linkCitations links each marker in a run', () => {
  expect(linkCitations('x[1][2]', 2)).toContain('(cite:1)');
  expect(linkCitations('x[1][2]', 2)).toContain('(cite:2)');
});

test('linkCitations leaves fenced code alone', () => {
  expect(linkCitations('a [1]\n```\narr[1]\n```', 1)).toBe('a \u200A[\u2009¹\u2009](cite:1)\n```\narr[1]\n```');
});

test('hostOf', () => expect(hostOf('https://www.nytimes.com/a')).toBe('nytimes.com'));
