import { authFetch, authStreamFetch } from './auth';
import { markReachable } from './reachability';
import { createSSEParser } from './sse';
import { createThinkSplitter } from './think';

export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
export type ApiToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
export type ApiMessage =
  | { role: 'system' | 'user'; content: string | ContentPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: ApiToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };
export type ToolDef = { type: 'function'; function: { name: string; description: string; parameters: object } };
export type StreamEvent =
  | { type: 'content'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool_calls'; calls: ApiToolCall[] }
  | { type: 'done'; finishReason: string | null; tokensPerSec?: number };

export interface StreamOpts {
  baseUrl: string;
  model?: string | null;
  messages: ApiMessage[];
  tools?: ToolDef[];
  /** 'required' makes the model call one of `tools` this round */
  toolChoice?: 'auto' | 'required';
  temperature?: number;
  thinking?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /** give up if response headers don't arrive in time (a black-holed Tailscale peer otherwise hangs ~2 min) */
  connectTimeoutMs?: number;
  /** give up if the stream goes silent this long (llama-server streams continuously, even while thinking) */
  idleTimeoutMs?: number;
}

export class LlmError extends Error {
  constructor(
    message: string,
    public status?: number,
    public network = false,
  ) {
    super(message);
  }
}

export const trimUrl = (u: string) => u.trim().replace(/\/+$/, '');

/** AbortSignal that fires after `ms`, or when `parent` aborts (Hermes lacks AbortSignal.timeout/any). */
export function timeoutSignal(ms: number, parent?: AbortSignal) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  parent?.addEventListener('abort', () => {
    clearTimeout(t);
    c.abort();
  });
  if (parent?.aborted) c.abort();
  return c.signal;
}

const abortError = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });

export async function* streamChat(o: StreamOpts): AsyncGenerator<StreamEvent> {
  if (!o.baseUrl.trim()) throw new LlmError('No server configured');
  const f = o.fetchImpl ?? authStreamFetch;
  // our own controller: aborted by the caller's signal or by a timeout (the network has no timeouts of its own)
  const ctl = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, ms);
  };
  const onCallerAbort = () => ctl.abort();
  if (o.signal?.aborted) ctl.abort();
  o.signal?.addEventListener('abort', onCallerAbort);
  const timeoutError = () => new LlmError('The server stopped responding', undefined, true);
  const idleMs = o.idleTimeoutMs ?? 120000;

  let res: any;
  arm(o.connectTimeoutMs ?? 15000);
  try {
    res = await f(`${trimUrl(o.baseUrl)}/v1/chat/completions`, {
      method: 'POST',
      signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({
        model: o.model ?? undefined,
        messages: o.messages,
        stream: true,
        tools: o.tools?.length ? o.tools : undefined,
        tool_choice: o.tools?.length ? o.toolChoice : undefined,
        temperature: o.temperature,
        ...(o.thinking === false ? { chat_template_kwargs: { enable_thinking: false } } : {}),
      }),
    });
  } catch (e: any) {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', onCallerAbort);
    if (timedOut) throw timeoutError();
    if (e?.name === 'AbortError' || o.signal?.aborted) throw abortError();
    throw new LlmError(e?.message ?? 'Network error', undefined, true);
  }
  arm(idleMs);
  if (!res.ok) {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', onCallerAbort);
    const body = await res.text().catch(() => '');
    let msg = body;
    try {
      msg = JSON.parse(body).error?.message ?? body;
    } catch {}
    throw new LlmError(msg || `HTTP ${res.status}`, res.status);
  }
  markReachable(o.baseUrl);

  const queue: StreamEvent[] = [];
  const think = createThinkSplitter();
  const calls: ApiToolCall[] = [];
  let finish: string | null = null;
  let tps: number | undefined;
  const emit = (x: { content: string; reasoning: string }) => {
    if (x.reasoning) queue.push({ type: 'reasoning', text: x.reasoning });
    if (x.content) queue.push({ type: 'content', text: x.content });
  };
  const parser = createSSEParser((data) => {
    if (data === '[DONE]') return;
    let j: any;
    try {
      j = JSON.parse(data);
    } catch {
      return;
    }
    if (j.timings?.predicted_per_second) tps = j.timings.predicted_per_second;
    const ch = j.choices?.[0];
    if (!ch) return;
    const d = ch.delta ?? {};
    if (d.reasoning_content) queue.push({ type: 'reasoning', text: d.reasoning_content });
    if (d.content) emit(think.push(d.content));
    for (const t of d.tool_calls ?? []) {
      const c = (calls[t.index ?? 0] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
      if (t.id) c.id = t.id;
      if (t.function?.name) c.function.name += t.function.name;
      if (t.function?.arguments) c.function.arguments += t.function.arguments;
    }
    if (ch.finish_reason) finish = ch.finish_reason;
  });

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  try {
    for (;;) {
      let r: { done: boolean; value?: Uint8Array };
      try {
        r = await reader.read();
      } catch (e: any) {
        if (timedOut) throw timeoutError();
        if (e?.name === 'AbortError' || o.signal?.aborted) throw abortError();
        throw new LlmError(e?.message ?? 'Connection lost', undefined, true);
      }
      if (r.done) break;
      arm(idleMs);
      parser.push(dec.decode(r.value, { stream: true }));
      while (queue.length) yield queue.shift()!;
    }
    parser.end();
    emit(think.end());
    while (queue.length) yield queue.shift()!;
    const done = calls.filter((c) => c?.function.name).map((c, i) => ({ ...c, id: c.id || `call_${i}` }));
    if (done.length) yield { type: 'tool_calls', calls: done };
    yield { type: 'done', finishReason: finish, tokensPerSec: tps };
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', onCallerAbort);
    reader.cancel?.().catch(() => {});
  }
}

export async function listModels(baseUrl: string, signal?: AbortSignal): Promise<string[]> {
  if (!baseUrl.trim()) throw new LlmError('No server configured');
  let r: Response;
  try {
    r = await authFetch(`${trimUrl(baseUrl)}/v1/models`, { signal: signal ?? timeoutSignal(8000) });
  } catch (e: any) {
    throw new LlmError(e?.message ?? 'Network error', undefined, true);
  }
  if (r.status === 401 || r.status === 403) throw new LlmError('The server rejected this phone’s key or pairing. Connect again.', r.status);
  if (!r.ok) throw new LlmError(`HTTP ${r.status}`, r.status);
  markReachable(baseUrl);
  const j = await r.json();
  return (j.data ?? []).map((m: any) => m.id as string);
}

/** llama-server's context size and vision support. Other servers (Ollama, LM Studio, vLLM) have no /props: vision is then unknown. */
export async function getServerProps(baseUrl: string): Promise<{ nCtx: number; vision?: boolean }> {
  if (!baseUrl.trim()) return { nCtx: 8192 };
  const r = await authFetch(`${trimUrl(baseUrl)}/props`, { signal: timeoutSignal(8000) });
  const j = r.ok ? await r.json().catch(() => null) : null;
  if (!j) return { nCtx: 8192 };
  markReachable(baseUrl);
  return { nCtx: j.default_generation_settings?.n_ctx ?? 8192, vision: !!j.modalities?.vision };
}

export async function generateTitle(baseUrl: string, model: string | null | undefined, user: string, reply: string) {
  if (!baseUrl.trim()) return 'New chat';
  const r = await authFetch(`${trimUrl(baseUrl)}/v1/chat/completions`, {
    method: 'POST',
    signal: timeoutSignal(30000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: model ?? undefined,
      max_tokens: 24,
      temperature: 0.3,
      chat_template_kwargs: { enable_thinking: false },
      messages: [
        {
          role: 'system',
          content: 'Write a short title (max 6 words) for this conversation. Reply with the title only — no quotes, no punctuation at the end.',
        },
        { role: 'user', content: `User: ${user.slice(0, 1500)}\n\nAssistant: ${reply.slice(0, 1500)}` },
      ],
    }),
  });
  const j = await r.json();
  const raw: string = j.choices?.[0]?.message?.content ?? '';
  return (
    raw
      .replace(/<think>[\s\S]*?<\/think>/g, '')
      .trim()
      .split('\n')[0]
      .replace(/^["'#*\s]+|["'.*\s]+$/g, '')
      .slice(0, 60) || 'New chat'
  );
}

export const prettyModel = (id: string) => {
  const base = id
    .split('/')
    .pop()!
    .replace(/\.gguf$/i, '');
  const m = base.match(/^(.*?)-(\d+(?:\.\d+)?[BbMm])(?![a-z])/);
  return m ? `${m[1]} ${m[2].toUpperCase()}` : base;
};
