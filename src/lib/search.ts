import { hostOf } from './citations';
import type { Source } from './db';
import { timeoutSignal, type ToolDef } from './llm';

export type SearchProvider = 'linkup' | 'exa' | 'firecrawl' | 'off';

export const PROVIDER_LABEL: Record<SearchProvider, string> = { linkup: 'Linkup', exa: 'Exa', firecrawl: 'Firecrawl', off: 'Off' };

export class SearchError extends Error {
  constructor(
    message: string,
    public kind: 'no_key' | 'http' | 'network',
  ) {
    super(message);
  }
}

export const WEB_SEARCH_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'web_search',
    description: 'Search the web for current information, news, facts you are unsure of, or anything after your training cutoff. Returns numbered sources.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Concise search query' } },
      required: ['query'],
    },
  },
};

const clip = (t: string, n: number) => (t.length > n ? t.slice(0, n).trimEnd() + '…' : t);

export async function webSearch(
  query: string,
  /** fast: lowest-latency search for voice calls (Linkup `flash` depth; other providers ignore it) */
  cfg: { provider: SearchProvider; apiKey: string; fast?: boolean; fetchImpl?: typeof fetch; signal?: AbortSignal },
): Promise<Source[]> {
  if (cfg.provider === 'off') return [];
  if (!cfg.apiKey) throw new SearchError(`Add a ${PROVIDER_LABEL[cfg.provider]} API key in Settings`, 'no_key');
  const f = cfg.fetchImpl ?? fetch;
  let res: Response;
  try {
    res =
      cfg.provider === 'linkup'
        ? await f('https://api.linkup.so/v1/search', {
            method: 'POST',
            signal: timeoutSignal(cfg.fast ? 5000 : 20000, cfg.signal),
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
            body: JSON.stringify({ q: query, depth: cfg.fast ? 'flash' : 'standard', outputType: 'searchResults', maxResults: 6 }),
          })
        : cfg.provider === 'exa'
        ? await f('https://api.exa.ai/search', {
            method: 'POST',
            signal: timeoutSignal(20000, cfg.signal),
            headers: { 'Content-Type': 'application/json', 'x-api-key': cfg.apiKey },
            body: JSON.stringify({ query, numResults: 6, type: 'auto', contents: { text: { maxCharacters: 3000 } } }),
          })
        : await f('https://api.firecrawl.dev/v1/search', {
            method: 'POST',
            signal: timeoutSignal(30000, cfg.signal),
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
            body: JSON.stringify({ query, limit: 5, scrapeOptions: { formats: ['markdown'], onlyMainContent: true } }),
          });
  } catch (e: any) {
    if (cfg.signal?.aborted) throw e;
    throw new SearchError(e?.name === 'AbortError' ? 'Search timed out' : 'Search service unreachable', 'network');
  }
  if (!res.ok) throw new SearchError(`Search failed (HTTP ${res.status})`, 'http');
  const j: any = await res.json();
  if (cfg.provider === 'linkup')
    return (j.results ?? [])
      .filter((r: any) => r.type !== 'image')
      .map((r: any) => ({ title: r.name || r.url, url: r.url, snippet: r.content || '' }));
  return cfg.provider === 'exa'
    ? (j.results ?? []).map((r: any) => ({ title: r.title || r.url, url: r.url, snippet: r.text || r.highlights?.join(' … ') || '' }))
    : (j.data ?? []).map((r: any) => ({ title: r.title || r.url, url: r.url, snippet: r.markdown || r.description || '' }));
}

export function formatForModel(query: string, sources: Source[]) {
  if (!sources.length) return `No results for "${query}".`;
  return (
    sources.map((s, i) => `[${i + 1}] ${s.title}\nURL: ${s.url}\n${clip(s.snippet, 2400)}`).join('\n\n') +
    '\n\nCite sources inline as [n] using the numbers above.'
  );
}

export const FETCH_URL_TOOL: ToolDef = {
  type: 'function',
  function: {
    name: 'fetch_url',
    description: 'Fetch and read the text content of a specific web page URL, e.g. one the user pasted. Returns the page as a numbered source.',
    parameters: {
      type: 'object',
      properties: { url: { type: 'string', description: 'Full http(s) URL of the page' } },
      required: ['url'],
    },
  },
};

const PAGE_CHARS = 15000;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Crude HTML → plain text: drops script/style/etc., turns block tags into newlines, strips the rest. */
export function htmlToText(html: string): { title: string; text: string } {
  const title = decode(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim();
  const text = decode(
    html
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style|noscript|svg|head|title|template)\b[\s\S]*?<\/\1>/gi, '')
      .replace(/<\/?(p|div|br|li|tr|h[1-6]|section|article|header|footer|nav|ul|ol|table|blockquote|pre)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t\f\v ]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, text };
}

const decode = (s: string) =>
  s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });

/** Page text via the provider's scrape endpoint; '' when it has nothing. */
async function scrape(url: string, cfg: { provider: SearchProvider; apiKey: string; fetchImpl?: typeof fetch; signal?: AbortSignal }) {
  const f = cfg.fetchImpl ?? fetch;
  const post = (endpoint: string, headers: Record<string, string>, body: object) =>
    f(endpoint, { method: 'POST', signal: timeoutSignal(30000, cfg.signal), headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const bearer = { Authorization: `Bearer ${cfg.apiKey}` };
  const res =
    cfg.provider === 'linkup'
      ? await post('https://api.linkup.so/v1/fetch', bearer, { url })
      : cfg.provider === 'exa'
      ? await post('https://api.exa.ai/contents', { 'x-api-key': cfg.apiKey }, { urls: [url], text: { maxCharacters: PAGE_CHARS } })
      : await post('https://api.firecrawl.dev/v1/scrape', bearer, { url, formats: ['markdown'], onlyMainContent: true });
  if (!res.ok) return null;
  const j: any = await res.json();
  const r = cfg.provider === 'linkup' ? { text: j.markdown } : cfg.provider === 'exa' ? { text: j.results?.[0]?.text, title: j.results?.[0]?.title } : { text: j.data?.markdown, title: j.data?.metadata?.title };
  return typeof r.text === 'string' && r.text.trim() ? { title: r.title as string | undefined, text: r.text } : null;
}

/**
 * Reads one URL as text. Uses the configured search provider's scrape endpoint when a key is set
 * (renders JS, cleans boilerplate), else — or if that fails — a plain GET with htmlToText.
 * Throws SearchError (message is safe to show the model); rethrows aborts.
 */
export async function fetchUrl(
  url: string,
  cfg: { provider: SearchProvider; apiKey: string; fetchImpl?: typeof fetch; signal?: AbortSignal },
): Promise<{ title: string; url: string; text: string }> {
  url = url.trim();
  if (!/^https?:\/\/[^\s/]+/i.test(url)) throw new SearchError('Not a valid http(s) URL', 'http');
  const done = (title: string | undefined, text: string) => ({
    title: title || hostOf(url),
    url,
    text: text.length > PAGE_CHARS ? text.slice(0, PAGE_CHARS).trimEnd() + '\n[truncated]' : text,
  });
  if (cfg.provider !== 'off' && cfg.apiKey) {
    try {
      const r = await scrape(url, cfg);
      if (r) return done(r.title, r.text);
    } catch (e: any) {
      if (cfg.signal?.aborted) throw e;
    }
  }
  let res: Response;
  try {
    res = await (cfg.fetchImpl ?? fetch)(url, { signal: timeoutSignal(20000, cfg.signal), headers: { Accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5' } });
  } catch (e: any) {
    if (cfg.signal?.aborted) throw e;
    throw new SearchError(e?.name === 'AbortError' ? 'Page timed out' : 'Page unreachable', 'network');
  }
  if (!res.ok) throw new SearchError(`Page returned HTTP ${res.status}`, 'http');
  const type = res.headers?.get?.('content-type') ?? 'text/html';
  if (!/^(text\/|application\/(json|xml|xhtml|.*\+(json|xml)))/i.test(type)) throw new SearchError(`Can't read ${type.split(';')[0]} content`, 'http');
  const body = await res.text();
  if (/html/i.test(type)) {
    const p = htmlToText(body);
    if (!p.text) throw new SearchError('Page has no readable text (it may need JavaScript)', 'http');
    return done(p.title, p.text);
  }
  return done(undefined, body.trim());
}
