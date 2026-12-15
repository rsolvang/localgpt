import { LlmError, timeoutSignal, trimUrl } from './llm';
import type { Settings } from './settings';

/**
 * Optional services a gateway can expose. Each one maps to the setting the rest of the app already reads
 * (empty = feature off) and to the gateway path that serves it.
 */
export const SERVICES = {
  tts: { label: 'Voice synthesis', setting: 'ttsUrl', path: '/svc/tts' },
  stt: { label: 'Transcription', setting: 'whisperUrl', path: '/svc/stt/v1' },
  embeddings: { label: 'Past-chat search', setting: 'embeddingUrl', path: '/svc/embeddings' },
  browser: { label: 'Browser', setting: 'browserUrl', path: '/svc/browser' },
  code: { label: 'Code', setting: 'codeUrl', path: '/svc/code' },
} as const satisfies Record<string, { label: string; setting: keyof Settings; path: string }>;
export type ServiceId = keyof typeof SERVICES;
const isService = (s: unknown): s is ServiceId => typeof s === 'string' && Object.prototype.hasOwnProperty.call(SERVICES, s);

export interface ConnectionProfile {
  /** gateway: paired through server/gateway with a device token; direct: any OpenAI-compatible server, optional API key */
  kind: 'gateway' | 'direct';
  /** server root without /v1 */
  baseUrl: string;
  deviceId?: string;
  credentialId?: string;
  /** the user accepted plain HTTP on a network they trust */
  trustedHttp: boolean;
  services: ServiceId[];
}

/** `192.168.1.5:1234/v1/` → `http://192.168.1.5:1234`: the app appends /v1/... itself. */
export function normalizeServerUrl(input: string) {
  let u = input.trim().replace(/\/+$/, '');
  if (u && !/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = `http://${u}`;
  return u.replace(/\/v1\/(?:models|chat\/completions)$/i, '').replace(/\/v1$/i, '').replace(/\/+$/, '');
}

/** Plain HTTP leaving the phone outside a Tailscale tailnet: anyone on that network can read it. */
export function needsTrust(url: string) {
  const m = /^(https?):\/\/(\[[^\]]+\]|[^/:?#]+)/i.exec(url.trim());
  if (!m || m[1].toLowerCase() !== 'http') return false;
  const host = m[2].toLowerCase();
  if (host === 'localhost' || host.endsWith('.ts.net') || host === '10.0.2.2' || host === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(host)) return false;
  const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  return !(ip && +ip[1] === 100 && +ip[2] >= 64 && +ip[2] <= 127); // 100.64.0.0/10: Tailscale (WireGuard-encrypted)
}

/** `localgpt://connect?url=…&code=…`, from the gateway's QR code or pasted. */
export function parsePairLink(text: string): { url: string; code: string } | null {
  const m = /^localgpt:\/\/connect\/?\?(.+)$/i.exec(text.trim());
  if (!m) return null;
  const q: Record<string, string> = {};
  for (const kv of m[1].split('&')) {
    const [k, v = ''] = kv.split('=');
    try {
      q[k] = decodeURIComponent(v.replace(/\+/g, ' '));
    } catch {
      return null;
    }
  }
  return q.url && q.code && /^https?:\/\//i.test(q.url) ? { url: normalizeServerUrl(q.url), code: q.code } : null;
}

async function call(f: typeof fetch, url: string, init: RequestInit = {}) {
  try {
    return await f(url, { ...init, signal: init.signal ?? timeoutSignal(10000) });
  } catch {
    if (/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i.test(url)) {
      throw new LlmError('On Android, localhost points to this phone. Enter your computer’s Wi-Fi or Tailscale address.', undefined, true);
    }
    throw new LlmError(`Can't reach ${url.replace(/^https?:\/\//, '').split('/')[0]}. Check the address and that your phone is on the same network or Tailscale.`, undefined, true);
  }
}

const errorText = async (r: Response) => {
  const body = await r.text().catch(() => '');
  try {
    return JSON.parse(body).error?.message ?? body;
  } catch {
    return body || `HTTP ${r.status}`;
  }
};

/** Is this a localGPT gateway (needs pairing) or a model server used directly? */
export async function detectKind(baseUrl: string, f: typeof fetch = fetch): Promise<'gateway' | 'direct'> {
  const r = await call(f, `${trimUrl(baseUrl)}/localgpt/health`);
  const j = r.ok ? await r.json().catch(() => null) : null;
  return j?.service === 'localgpt-gateway' ? 'gateway' : 'direct';
}

export async function pairDevice(baseUrl: string, code: string, name: string, f: typeof fetch = fetch) {
  const r = await call(f, `${trimUrl(baseUrl)}/localgpt/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: code.trim(), name }),
  });
  if (!r.ok) throw new LlmError(await errorText(r), r.status);
  const j = await r.json();
  return { deviceId: String(j.device_id), token: String(j.token), services: (j.services ?? []).filter(isService) as ServiceId[] };
}

export interface TestResult {
  models: string[];
  nCtx: number;
  vision?: boolean;
  services: ServiceId[];
}

/** Checks the server with the credential the user is about to save. Nothing is stored until this passes. */
export async function testConnection(p: Pick<ConnectionProfile, 'kind' | 'baseUrl'>, secret: string, f: typeof fetch = fetch): Promise<TestResult> {
  const base = trimUrl(p.baseUrl);
  const headers: Record<string, string> = secret ? { Authorization: `Bearer ${secret}` } : {};
  let services: ServiceId[] = [];
  if (p.kind === 'gateway') {
    const r = await call(f, `${base}/localgpt/info`, { headers });
    if (!r.ok) throw new LlmError(await errorText(r), r.status);
    services = ((await r.json()).services ?? []).filter(isService);
  }
  const r = await call(f, `${base}/v1/models`, { headers });
  if (r.status === 401 || r.status === 403) throw new LlmError(p.kind === 'gateway' ? await errorText(r) : 'The server wants an API key, or this key is wrong.', r.status);
  if (!r.ok) throw new LlmError(`The model server answered: ${await errorText(r)}`, r.status);
  const j = await r.json().catch(() => null);
  if (!Array.isArray(j?.data)) throw new LlmError(`${base} isn't an OpenAI-compatible server (no model list at /v1/models).`);
  const models = j.data.map((m: { id?: unknown } | null) => m?.id).filter((id: unknown) => typeof id === 'string' && id.trim());
  if (!models.length) throw new LlmError('This server has no models. Load a chat model on your computer, then reconnect.');
  // Only llama-server has /props; Ollama, LM Studio and vLLM don't, and that's fine.
  const props = await call(f, `${base}/props`, { headers }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  return { models, services, nCtx: props?.default_generation_settings?.n_ctx ?? 8192, vision: props ? !!props.modalities?.vision : undefined };
}

/** Settings that follow from a connection: the chat URL, and each gateway service's URL and engine (empty = off). */
export function connectionSettings(p: ConnectionProfile | null, current: Settings): Partial<Settings> {
  const patch: Record<string, unknown> = { connection: p, serverUrl: p?.baseUrl ?? '' };
  if (current.serverUrl !== p?.baseUrl || current.connection?.deviceId !== p?.deviceId) {
    patch.pastChats = false;
    patch.memory = false;
  }
  const prev = current.connection?.kind === 'gateway' ? current.connection : null;
  for (const [id, svc] of Object.entries(SERVICES) as [ServiceId, (typeof SERVICES)[ServiceId]][]) {
    if (p?.kind === 'gateway') patch[svc.setting] = p.services.includes(id) ? `${trimUrl(p.baseUrl)}${svc.path}` : '';
    else if (prev) patch[svc.setting] = ''; // URLs of the gateway we're leaving
  }
  const on = (id: ServiceId) => p?.kind === 'gateway' && p.services.includes(id);
  const was = (id: ServiceId) => !!prev && prev.services.includes(id);
  if (on('tts') && !was('tts')) patch.ttsEngine = 'kokoro';
  if (!on('tts') && was('tts')) patch.ttsEngine = 'device';
  if (on('stt') && !was('stt')) patch.sttEngine = 'whisper';
  if (!on('stt') && was('stt')) patch.sttEngine = 'android';
  return patch as Partial<Settings>;
}
