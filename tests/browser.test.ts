import { BROWSE_TOOL, browse, browseResult, editFor, parseBrowseArgs, type BrowseJob } from '../src/lib/browser';

test('browse tool is picked for the user\'s specifics on live sites, not only when a browser is asked for', () => {
  const f = BROWSE_TOOL.function as { description: string; parameters: { properties: { task: { description: string } } } };
  expect(f.description).toMatch(/even when the user doesn't mention a browser/);
  expect(f.description).toMatch(/prices, availability and quotes/);
  expect(f.description).toMatch(/bookings/);
  expect(f.description).toMatch(/filling in forms/);
  expect(f.description).toMatch(/Prefer it over web_search/);
  expect(f.description).toMatch(/web_search or fetch_url for general facts/);
  expect(f.parameters.properties.task.description).toMatch(/every detail to enter \(dates, places, number of people/);
  expect(f.parameters.properties.task.description).toMatch(/what you know about the user/);
});

test('keystrokes that mirror a phone text field into the page field', () => {
  expect(editFor('', 'riy')).toEqual({ backspaces: 0, text: 'riy' });
  expect(editFor('riy', 'riyadh')).toEqual({ backspaces: 0, text: 'adh' });
  expect(editFor('riyadh', 'riya')).toEqual({ backspaces: 2, text: '' });
  expect(editFor('teh cat', 'the cat')).toEqual({ backspaces: 6, text: 'he cat' }); // autocorrect mid-word
  expect(editFor('same', 'same')).toEqual({ backspaces: 0, text: '' });
});

jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));

const enc = new TextEncoder();
/** A streaming response whose body yields `chunks`, then ends (or hangs open with `hold`). */
const streamRes = (chunks: string[], o: { status?: number; hold?: boolean } = {}) => {
  let i = 0;
  let release = () => {};
  return {
    ok: (o.status ?? 200) < 400,
    status: o.status ?? 200,
    body: {
      getReader: () => ({
        read: () =>
          i < chunks.length
            ? Promise.resolve({ done: false, value: enc.encode(chunks[i++]) })
            : o.hold
              ? new Promise((res) => (release = () => res({ done: true })))
              : Promise.resolve({ done: true }),
        cancel: () => (release(), Promise.resolve()),
      }),
    },
  };
};
const ev = (s: object) => `data: ${JSON.stringify(s)}\n\n`;
const state = (status: string, extra: object = {}) => ({ status, reason: null, url: 'https://a.com/x', steps: [], answer: null, error: null, width: 1280, height: 713, ...extra });

function fakeFetch(eventResponses: any[]) {
  const calls: { url: string; init?: any }[] = [];
  const f = jest.fn(async (url: string, init?: any) => {
    calls.push({ url, init });
    if (url.endsWith('/run')) return { ok: true, status: 200, json: async () => ({ id: 'r1' }) };
    if (url.endsWith('/events')) {
      const next = eventResponses.shift();
      if (next instanceof Error) throw next;
      return next;
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  });
  return { f: f as unknown as typeof fetch, calls };
}

const save = async (j: BrowseJob) => ({ id: 's', messageId: 'm', kind: 'image' as const, name: 's.jpg', mime: 'image/jpeg', size: 1, uri: 'file:///s.jpg', width: j.width, height: j.height });

test('follows the run to the end and returns the result and screenshot', async () => {
  const steps = [{ n: 1, action: 'click', text: 'Open search' }];
  const { f, calls } = fakeFetch([streamRes([ev(state('running')), ev(state('running', { steps })), ev(state('done', { steps, answer: '42' }))])]);
  const jobs: BrowseJob[] = [];
  const r = await browse('http://b/', { task: 't' }, 'm', new AbortController().signal, (j) => jobs.push(j), { fetchImpl: f, save });
  expect(JSON.parse(calls[0].init.body)).toEqual({ task: 't' });
  expect(jobs.map((j) => j.status)).toEqual(['starting', 'running', 'running', 'running', 'done']);
  expect(jobs.at(-1)).toMatchObject({ base: 'http://b', id: 'r1', steps, answer: '42', width: 1280 });
  expect(r.result).toMatch(/finished after 1 step\.\nLast page: https:\/\/a\.com\/x\nResult: 42/);
  expect(r.shot?.uri).toBe('file:///s.jpg');
});

test('reconnects after the connection drops, without losing state', async () => {
  const { f } = fakeFetch([streamRes([ev(state('running'))]), new Error('Network request failed'), streamRes([ev(state('done', { answer: 'ok' }))])]);
  const r = await browse('http://b', { task: 't' }, 'm', new AbortController().signal, () => {}, { fetchImpl: f, retryMs: 1, save });
  expect(r.result).toMatch(/Result: ok/);
});

test('a run the agent no longer knows fails the tool call', async () => {
  const { f } = fakeFetch([streamRes([], { status: 404 })]);
  await expect(browse('http://b', { task: 't' }, 'm', new AbortController().signal, () => {}, { fetchImpl: f, retryMs: 1, save })).rejects.toThrow(/lost the task/);
});

test('aborting stops the run on the agent', async () => {
  const { f } = fakeFetch([streamRes([ev(state('running'))], { hold: true })]);
  const stops: string[] = [];
  const realFetch = global.fetch;
  global.fetch = jest.fn(async (url: any) => (stops.push(String(url)), { ok: true })) as any;
  const ac = new AbortController();
  const p = browse('http://b', { task: 't' }, 'm', ac.signal, (j) => j.status === 'running' && setTimeout(() => ac.abort(), 5), { fetchImpl: f, save });
  await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  expect(stops).toContain('http://b/run/r1/stop');
  global.fetch = realFetch;
});

test('result text for stopped and failed runs', () => {
  const j: BrowseJob = { base: 'b', id: 'r', task: 't', status: 'stopped', steps: [{ n: 1, action: 'goto', text: 'Open a.com' }], url: 'https://a.com' };
  expect(browseResult(j)).toMatch(/^The user stopped the browser after 1 steps\.\nLast page: https:\/\/a\.com\nSteps: Open a\.com/);
  expect(browseResult({ ...j, status: 'error', error: 'The task took too long' })).toMatch(/^The browser task failed: The task took too long\./);
});

test('parses truncated browse arguments', () => {
  expect(parseBrowseArgs('{"task":"find x","url":"https://a.com"}')).toEqual({ task: 'find x', url: 'https://a.com' });
  expect(parseBrowseArgs('{"task":"find \\"x\\" now", "url": "https://a.c')).toEqual({ task: 'find \\"x\\" now', url: 'https://a.c' });
  expect(parseBrowseArgs('{"task":"t","url":""}')).toEqual({ task: 't', url: undefined });
});
