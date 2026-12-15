import { timeoutSignal, trimUrl } from './llm';

/** Speech-to-speech over llama.cpp's OpenAI-style realtime WebSocket (LFM3-Audio). No server VAD: the client ends each turn. */

export interface Rates {
  input: number;
  output: number;
}
type Ev = { type: string; [k: string]: any };
type WSCtor = new (url: string) => WebSocket;

/** ws(s)://host:port/v1/realtime → http(s)://host:port */
export const realtimeHttpBase = (url: string) =>
  trimUrl(url.trim().split('?')[0])
    .replace(/^ws(s?):\/\//i, 'http$1://')
    .replace(/\/v1\/realtime$/, '');

const withQuery = (url: string, q: string) => trimUrl(url) + (url.includes('?') ? '&' : '?') + q;

/** Rough audio cost in context, from the server's output_tokens for a known reply length (~14/s); input is assumed alike. */
export const AUDIO_TOKENS_PER_SEC = 15;
export const CONTEXT_TOKENS = 16384;

/** Opens a socket and waits for `session.created`; events after it go to `onEvent`. */
function open(url: string, onEvent: (e: Ev) => void, onClose: () => void, WS: WSCtor, timeoutMs = 8000): Promise<{ ws: WebSocket; session: any }> {
  return new Promise((resolve, reject) => {
    let ws: WebSocket;
    try {
      ws = new WS(url);
    } catch (e: any) {
      return reject(new Error(e?.message ?? `Bad URL: ${url}`));
    }
    let ready = false;
    const fail = (msg: string) => {
      if (ready) return;
      ready = true;
      clearTimeout(t);
      try {
        ws.close();
      } catch {}
      reject(new Error(msg));
    };
    const t = setTimeout(() => fail('The voice server did not answer'), timeoutMs);
    ws.onmessage = (m) => {
      let e: Ev;
      try {
        e = JSON.parse(typeof m.data === 'string' ? m.data : '');
      } catch {
        return;
      }
      if (ready) return onEvent(e);
      if (e.type === 'error') return fail(e.error?.message ?? 'The voice server refused the session');
      if (e.type !== 'session.created') return;
      ready = true;
      clearTimeout(t);
      resolve({ ws, session: e.session });
    };
    ws.onerror = () => fail("Can't reach the voice server");
    ws.onclose = () => (ready ? onClose() : fail("Can't reach the voice server"));
  });
}

const ratesOf = (session: any): Rates => ({
  input: session?.audio?.input?.format?.rate ?? 16000,
  output: session?.audio?.output?.format?.rate ?? 24000,
});

export interface ConversationHandlers {
  onResponseStart?: (id: string) => void;
  onText?: (delta: string) => void;
  onAudio?: (base64: string, rate: number) => void;
  /** status: 'completed', or 'cancelled' after `cancel()` */
  onResponseDone?: (r: { id: string; text: string; status: string }) => void;
  onError?: (message: string) => void;
  /** the socket closed without `close()` */
  onClose?: () => void;
}

/** One conversation session. Every turn stays in the model's context until the session is closed. */
export class RealtimeConversation {
  rates: Rates = { input: 16000, output: 24000 };
  model = '';
  /** estimated context tokens used so far */
  used = 0;
  private ws: WebSocket | null = null;
  private closed = false;
  private current: { id: string; text: string } | null = null;
  private cancelled = new Set<string>();
  private cancelNext = false;
  private pendingAudioMs = 0;

  constructor(
    private url: string,
    private h: ConversationHandlers,
    private WS: WSCtor = WebSocket,
  ) {}

  async connect(session: { instructions: string; maxOutputTokens?: number | 'inf' }) {
    const { ws, session: s } = await open(
      trimUrl(this.url),
      (e) => this.onEvent(e),
      () => !this.closed && this.h.onClose?.(),
      this.WS,
    );
    this.ws = ws;
    this.rates = ratesOf(s);
    this.model = s?.model ?? '';
    this.send({
      type: 'session.update',
      session: { instructions: session.instructions, output_modalities: ['text', 'audio'], max_output_tokens: session.maxOutputTokens ?? 'inf' },
    });
    this.used = Math.ceil(session.instructions.length / 4);
    return this.rates;
  }

  private send(e: Ev) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(e));
  }

  /** base64 PCM16 mono at `rates.input` */
  append(audio: string) {
    this.send({ type: 'input_audio_buffer.append', audio });
    this.pendingAudioMs += ((audio.length * 3) / 4 / 2 / this.rates.input) * 1000;
  }

  /** drops audio appended since the last turn */
  clear() {
    this.send({ type: 'input_audio_buffer.clear' });
    this.pendingAudioMs = 0;
  }

  /** ends the user's spoken turn and asks for the reply */
  respond() {
    this.used += Math.ceil((this.pendingAudioMs / 1000) * AUDIO_TOKENS_PER_SEC);
    this.pendingAudioMs = 0;
    this.cancelNext = false;
    this.send({ type: 'input_audio_buffer.commit' });
    this.send({ type: 'response.create' });
  }

  /** barge-in: stop the reply in progress (or the one about to start) and ignore its remaining audio */
  cancel() {
    if (this.current) this.cancelled.add(this.current.id);
    else this.cancelNext = true;
    this.send({ type: 'response.cancel' });
  }

  close() {
    this.closed = true;
    try {
      this.ws?.close();
    } catch {}
    this.ws = null;
  }

  private onEvent(e: Ev) {
    switch (e.type) {
      case 'response.created': {
        const id = e.response?.id ?? '';
        this.current = { id, text: '' };
        if (this.cancelNext) {
          this.cancelNext = false;
          this.cancelled.add(id);
          this.send({ type: 'response.cancel' });
        } else this.h.onResponseStart?.(id);
        return;
      }
      case 'response.output_text.delta':
        if (!this.current || this.cancelled.has(e.response_id ?? this.current.id)) return;
        this.current.text += e.delta ?? '';
        return this.h.onText?.(e.delta ?? '');
      case 'response.output_audio.delta':
        if (this.cancelled.has(e.response_id ?? this.current?.id)) return;
        return this.h.onAudio?.(e.delta, this.rates.output);
      case 'response.done': {
        const r = e.response ?? {};
        const id = r.id ?? this.current?.id ?? '';
        const cur = this.current;
        const text = cur && cur.id === id ? cur.text : '';
        this.used += r.usage?.output_tokens ?? Math.ceil(text.length / 4);
        const status = this.cancelled.has(id) ? 'cancelled' : (r.status ?? 'completed');
        this.cancelled.delete(id);
        if (cur?.id === id) this.current = null;
        return this.h.onResponseDone?.({ id, text, status });
      }
      case 'error':
        return this.h.onError?.(e.error?.message ?? 'The voice server reported an error');
    }
  }
}

/**
 * Second socket with `?intent=transcription`: the conversation socket never transcribes the user, so the same
 * audio goes here to put the user's words in the chat. Needs a server with a free slot (llama-server
 * `--parallel 2`); with one slot the socket just waits, so `connect` gives up after `timeoutMs`.
 */
export class RealtimeTranscriber {
  private ws: WebSocket | null = null;
  private partial = new Map<string, string>();
  private pending: { item?: string; resolve: (t: string) => void; timer: ReturnType<typeof setTimeout> }[] = [];

  constructor(
    private url: string,
    private WS: WSCtor = WebSocket,
  ) {}

  async connect(timeoutMs = 1500) {
    const { ws } = await open(
      withQuery(this.url, 'intent=transcription'),
      (e) => this.onEvent(e),
      () => this.flushAll(),
      this.WS,
      timeoutMs,
    );
    this.ws = ws;
  }

  private send(e: Ev) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(e));
  }

  append(audio: string) {
    this.send({ type: 'input_audio_buffer.append', audio });
  }

  clear() {
    this.send({ type: 'input_audio_buffer.clear' });
  }

  /** commits the speech appended so far; resolves with its transcript, or what arrived of it by the timeout */
  commit(timeoutMs = 5000): Promise<string> {
    if (this.ws?.readyState !== 1) return Promise.resolve('');
    return new Promise((resolve) => {
      const p = {
        resolve,
        item: undefined as string | undefined,
        timer: setTimeout(() => this.settle(p, (p.item && this.partial.get(p.item)) || ''), timeoutMs),
      };
      this.pending.push(p);
      this.send({ type: 'input_audio_buffer.commit' });
    });
  }

  close() {
    this.flushAll();
    try {
      this.ws?.close();
    } catch {}
    this.ws = null;
  }

  private settle(p: (typeof this.pending)[number], text: string) {
    clearTimeout(p.timer);
    this.pending = this.pending.filter((x) => x !== p);
    if (p.item) this.partial.delete(p.item);
    p.resolve(text.trim());
  }

  private flushAll() {
    for (const p of [...this.pending]) this.settle(p, (p.item && this.partial.get(p.item)) || '');
  }

  private onEvent(e: Ev) {
    if (e.type === 'conversation.item.input_audio_transcription.delta') {
      this.partial.set(e.item_id, (this.partial.get(e.item_id) ?? '') + (e.delta ?? ''));
    } else if (e.type === 'input_audio_buffer.committed') {
      const p = this.pending.find((x) => !x.item);
      if (p) p.item = e.item_id;
    } else if (e.type === 'conversation.item.input_audio_transcription.completed') {
      const p = this.pending.find((x) => x.item === e.item_id) ?? this.pending.find((x) => !x.item);
      // the final event can come up short of the streamed deltas; keep whichever heard more
      const streamed = this.partial.get(e.item_id) ?? '';
      if (p) this.settle(p, (e.transcript ?? '').length >= streamed.length ? (e.transcript ?? '') : streamed);
    }
  }
}

/** base64 PCM16 mono chunks → a WAV file's bytes (for transcribing a turn elsewhere) */
export function pcmWav(chunks: string[], rate: number): Uint8Array {
  const parts = chunks.map((c) => Uint8Array.from(atob(c), (ch) => ch.charCodeAt(0)));
  const size = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(44 + size);
  const v = new DataView(out.buffer);
  const tag = (at: number, s: string) => [...s].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
  tag(0, 'RIFF');
  v.setUint32(4, 36 + size, true);
  tag(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  tag(36, 'data');
  v.setUint32(40, size, true);
  let at = 44;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Settings → Test: the server answers and opens a session. */
export async function checkRealtime(url: string, WS: WSCtor = WebSocket): Promise<string> {
  const r = await fetch(`${realtimeHttpBase(url)}/health`, { signal: timeoutSignal(5000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const { ws, session } = await open(
    trimUrl(url),
    () => {},
    () => {},
    WS,
  );
  ws.close();
  const rates = ratesOf(session);
  return `Connected · ${session?.model ?? 'realtime'} · ${rates.input / 1000} kHz in, ${rates.output / 1000} kHz out`;
}
