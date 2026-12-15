import { authHeaders, inScope, setAuth } from '../src/lib/auth';
import { connectionSettings, detectKind, needsTrust, normalizeServerUrl, pairDevice, parsePairLink, testConnection } from '../src/lib/connection';
import { extractMemories } from '../src/lib/memories';
import { generateTitle, getServerProps, listModels, streamChat } from '../src/lib/llm';
import { DEFAULT_SETTINGS } from '../src/lib/settings';

jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));
jest.mock('expo-secure-store', () => ({}));
jest.useFakeTimers(); // request timeouts never fire against the in-memory server

/** Minimal fetch double: routes by URL suffix, records every call. */
function fakeServer(routes: Record<string, { status?: number; body: unknown }>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const hit = Object.entries(routes).find(([path]) => url.endsWith(path));
    const status = hit ? (hit[1].status ?? 200) : 404;
    const body = hit ? hit[1].body : { error: 'not found' };
    return { ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) } as Response;
  });
  return { f: f as unknown as typeof fetch, calls };
}

test('server addresses accept a /v1 suffix, trailing slashes and a missing scheme', () => {
  expect(normalizeServerUrl('http://192.168.1.5:1234/v1/')).toBe('http://192.168.1.5:1234');
  expect(normalizeServerUrl(' 192.168.1.5:11434 ')).toBe('http://192.168.1.5:11434');
  expect(normalizeServerUrl('https://gpt.example.com/llm/V1')).toBe('https://gpt.example.com/llm');
});

test('plain HTTP needs explicit trust except on loopback and Tailscale', () => {
  expect(needsTrust('http://192.168.1.5:8765')).toBe(true);
  expect(needsTrust('http://desktop.local:11434')).toBe(true);
  expect(needsTrust('http://100.101.102.103:8765')).toBe(false);
  expect(needsTrust('http://box.tail1234.ts.net:8765')).toBe(false);
  expect(needsTrust('http://10.0.2.2:11434')).toBe(false);
  expect(needsTrust('https://192.168.1.5')).toBe(false);
});

test('pairing links from the gateway QR code parse, anything else does not', () => {
  const link = 'localgpt://connect?url=http%3A%2F%2F100.101.102.103%3A8765&code=ABCD-EFGH-JKMN';
  expect(parsePairLink(link)).toEqual({ url: 'http://100.101.102.103:8765', code: 'ABCD-EFGH-JKMN' });
  expect(parsePairLink('https://evil.example/connect?url=x&code=y')).toBeNull();
  expect(parsePairLink('localgpt://connect?url=javascript%3Aalert(1)&code=y')).toBeNull();
  expect(parsePairLink('localgpt://connect?url=http%3A%2F%2Fa')).toBeNull();
});

test('the credential only goes to the connected server, never to look-alike or other hosts', () => {
  setAuth('http://100.101.102.103:8765', 'lgd_secret');
  expect(authHeaders('http://100.101.102.103:8765/v1/chat/completions')).toEqual({ Authorization: 'Bearer lgd_secret' });
  expect(authHeaders('http://100.101.102.103:8765/svc/tts/v1/audio/speech')).toEqual({ Authorization: 'Bearer lgd_secret' });
  for (const other of [
    'http://100.101.102.103:8765.evil.com/v1/models',
    'http://100.101.102.103:9999/v1/models',
    'https://100.101.102.103:8765/v1/models',
    'http://user@100.101.102.103:8765/v1/models',
    'https://api.linkup.so/v1/search',
    'not a url',
  ]) expect(authHeaders(other)).toEqual({});
  expect(inScope('https://host/llm/v1/models', 'https://host/llm')).toBe(true);
  expect(inScope('https://host/llmx/v1/models', 'https://host/llm')).toBe(false);
  setAuth('', '');
  expect(authHeaders('http://100.101.102.103:8765/v1/models')).toEqual({});
});

test('app requests to the server carry the credential; a missing /props is not an error', async () => {
  const { f, calls } = fakeServer({ '/v1/models': { body: { data: [{ id: 'qwen3:8b' }] } } });
  const orig = global.fetch;
  global.fetch = f;
  try {
    setAuth('http://192.168.1.5:11434', 'sk-local');
    expect(await listModels('http://192.168.1.5:11434')).toEqual(['qwen3:8b']);
    expect(await getServerProps('http://192.168.1.5:11434')).toEqual({ nCtx: 8192 }); // Ollama: 404, vision unknown
    expect(calls.map((c) => (c.init?.headers as Record<string, string>).Authorization)).toEqual(['Bearer sk-local', 'Bearer sk-local']);
  } finally {
    global.fetch = orig;
    setAuth('', '');
  }
});

test('direct connection test lists models with the key and tolerates servers without /props', async () => {
  const { f, calls } = fakeServer({ '/v1/models': { body: { data: [{ id: 'lmstudio-community/gemma-3-12b' }] } } });
  const r = await testConnection({ kind: 'direct', baseUrl: 'http://192.168.1.5:1234' }, 'sk-1', f);
  expect(r).toEqual({ models: ['lmstudio-community/gemma-3-12b'], services: [], nCtx: 8192, vision: undefined });
  expect(calls[0].url).toBe('http://192.168.1.5:1234/v1/models');
  expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe('Bearer sk-1');
});

test('llama-server /props sets context size and vision', async () => {
  const { f } = fakeServer({
    '/v1/models': { body: { data: [{ id: 'm' }] } },
    '/props': { body: { default_generation_settings: { n_ctx: 32768 }, modalities: { vision: true } } },
  });
  expect(await testConnection({ kind: 'direct', baseUrl: 'http://h:8080' }, '', f)).toMatchObject({ nCtx: 32768, vision: true });
});

test('a wrong key and a non-OpenAI server give clear errors', async () => {
  await expect(testConnection({ kind: 'direct', baseUrl: 'http://h:1' }, 'bad', fakeServer({ '/v1/models': { status: 401, body: {} } }).f)).rejects.toThrow('API key');
  await expect(testConnection({ kind: 'direct', baseUrl: 'http://h:1' }, '', fakeServer({ '/v1/models': { body: '<html>' } }).f)).rejects.toThrow('OpenAI-compatible');
  const down = jest.fn(async () => { throw new TypeError('Network request failed'); }) as unknown as typeof fetch;
  await expect(testConnection({ kind: 'direct', baseUrl: 'http://h:1' }, '', down)).rejects.toThrow("Can't reach h:1");
});

test('gateway: detect, pair, then test with the device token and read its services', async () => {
  const { f, calls } = fakeServer({
    '/localgpt/health': { body: { service: 'localgpt-gateway', version: 1 } },
    '/localgpt/pair': { body: { device_id: 'd1', token: 'lgd_tok', services: ['tts', 'code', 'future-thing'] } },
    '/localgpt/info': { body: { services: ['tts', 'code', 'future-thing'] } },
    '/v1/models': { body: { data: [{ id: 'llama3.2' }] } },
  });
  const base = 'http://100.101.102.103:8765';
  expect(await detectKind(base, f)).toBe('gateway');
  const paired = await pairDevice(base, ' ABCD-EFGH-JKMN ', 'Pixel 7', f);
  expect(paired).toEqual({ deviceId: 'd1', token: 'lgd_tok', services: ['tts', 'code'] });
  expect(JSON.parse(String(calls[1].init?.body))).toEqual({ code: 'ABCD-EFGH-JKMN', name: 'Pixel 7' });
  const r = await testConnection({ kind: 'gateway', baseUrl: base }, paired.token, f);
  expect(r).toMatchObject({ models: ['llama3.2'], services: ['tts', 'code'] });
  expect(calls.slice(2).every((c) => (c.init?.headers as Record<string, string>).Authorization === 'Bearer lgd_tok')).toBe(true);
});

test('a replayed or expired pairing code shows the gateway’s message', async () => {
  const { f } = fakeServer({ '/localgpt/pair': { status: 401, body: { error: { message: 'This pairing code is wrong, expired or already used.' } } } });
  await expect(pairDevice('http://h:8765', 'ABCD', 'p', f)).rejects.toThrow('already used');
  expect(await detectKind('http://h:11434', fakeServer({}).f)).toBe('direct');
});

test('gateway services become service URLs; leaving the gateway clears them', () => {
  const gw = connectionSettings({ kind: 'gateway', baseUrl: 'http://100.1.2.3:8765', trustedHttp: false, services: ['tts', 'stt', 'code'] }, DEFAULT_SETTINGS);
  expect(gw).toMatchObject({
    serverUrl: 'http://100.1.2.3:8765',
    ttsUrl: 'http://100.1.2.3:8765/svc/tts',
    whisperUrl: 'http://100.1.2.3:8765/svc/stt/v1',
    codeUrl: 'http://100.1.2.3:8765/svc/code',
    browserUrl: '',
    embeddingUrl: '',
    ttsEngine: 'kokoro',
    sttEngine: 'whisper',
  });
  const after = { ...DEFAULT_SETTINGS, ...gw };
  const direct = connectionSettings({ kind: 'direct', baseUrl: 'http://192.168.1.5:11434', trustedHttp: true, services: [] }, after);
  expect(direct).toMatchObject({ serverUrl: 'http://192.168.1.5:11434', ttsUrl: '', whisperUrl: '', codeUrl: '', ttsEngine: 'device', sttEngine: 'android' });
  // a direct connection leaves URLs the user typed alone
  expect(connectionSettings({ kind: 'direct', baseUrl: 'http://x', trustedHttp: true, services: [] }, { ...DEFAULT_SETTINGS, codeUrl: 'http://x:9200' })).not.toHaveProperty('codeUrl');
  expect(connectionSettings(null, after)).toMatchObject({ connection: null, serverUrl: '', ttsUrl: '' });
});

test('changing servers resets consent before indexing history', () => {
  const current = { ...DEFAULT_SETTINGS, serverUrl: 'https://old', pastChats: true, memory: true };
  expect(connectionSettings({ kind: 'gateway', baseUrl: 'https://new', services: ['embeddings'], trustedHttp: false }, current))
    .toMatchObject({ pastChats: false, memory: false });
});

test('a server with no chat models cannot complete setup', async () => {
  const { f } = fakeServer({ '/v1/models': { body: { data: [] } } });
  await expect(testConnection({ kind: 'direct', baseUrl: 'http://h' }, '', f)).rejects.toThrow('Load a chat model');
});

test('a URL containing user information never gets the token', () => {
  expect(inScope('https://server@elsewhere.invalid/v1/models', 'https://server')).toBe(false);
});

test('pasting a complete OpenAI endpoint keeps its proxy prefix', () => {
  for (const suffix of ['/v1/models', '/v1/chat/completions/']) {
    expect(normalizeServerUrl('https://example.org/llm' + suffix)).toBe('https://example.org/llm');
  }
  expect(needsTrust('http://127.example.org')).toBe(true);
});

test('unreachable localhost explains which device the address points to', async () => {
  const offline = jest.fn(async () => { throw new TypeError('Network request failed'); }) as unknown as typeof fetch;
  await expect(detectKind('http://localhost:1234', offline)).rejects.toThrow('this phone');
});

test('before setup the app sends no chat, model, memory or title requests', async () => {
  const original = global.fetch;
  const f = jest.fn();
  global.fetch = f;
  try {
    expect(await getServerProps('')).toEqual({ nCtx: 8192 });
    await expect(listModels('')).rejects.toThrow('No server configured');
    await expect(streamChat({ baseUrl: '', messages: [], fetchImpl: f }).next()).rejects.toThrow('No server configured');
    expect(await generateTitle('', null, 'hello', 'world')).toBe('New chat');
    expect(await extractMemories('', null, 'hello', 'world', [])).toEqual({ add: [], update: [] });
    expect(f).not.toHaveBeenCalled();
  } finally {
    global.fetch = original;
  }
});
