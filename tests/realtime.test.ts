import { pcmWav, RealtimeConversation, realtimeHttpBase, RealtimeTranscriber } from '../src/lib/realtime';

class FakeWS {
  static last: FakeWS;
  readyState = 1;
  sent: any[] = [];
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeWS.last = this;
  }
  send(s: string) {
    this.sent.push(JSON.parse(s));
  }
  close() {
    this.readyState = 3;
  }
  emit(e: object) {
    this.onmessage?.({ data: JSON.stringify(e) });
  }
}
const WS = FakeWS as unknown as new (url: string) => WebSocket;
const created = {
  type: 'session.created',
  session: { model: 'LFM3-Audio-2B', audio: { input: { format: { rate: 16000 } }, output: { format: { rate: 24000 } } } },
};
const tick = () => new Promise((r) => setTimeout(r, 0));

test('http base from the realtime url', () => {
  expect(realtimeHttpBase('ws://model.example:8095/v1/realtime')).toBe('http://model.example:8095');
  expect(realtimeHttpBase('wss://voice.example.com/v1/realtime/')).toBe('https://voice.example.com');
  expect(realtimeHttpBase('ws://model.example:8095/v1/realtime?intent=transcription')).toBe('http://model.example:8095');
});

test('wav from base64 pcm chunks', () => {
  const b64 = (a: number[]) => Buffer.from(Int16Array.from(a).buffer).toString('base64');
  const w = pcmWav([b64([1, -1]), b64([32767])], 16000);
  const v = new DataView(w.buffer);
  expect(Buffer.from(w.slice(0, 4)).toString()).toBe('RIFF');
  expect(v.getUint32(24, true)).toBe(16000);
  expect(v.getUint32(40, true)).toBe(6);
  expect([v.getInt16(44, true), v.getInt16(46, true), v.getInt16(48, true)]).toEqual([1, -1, 32767]);
});

test('conversation: rates from session.created, session.update first, a turn, then the reply', async () => {
  const audio: string[] = [];
  const done: any[] = [];
  const c = new RealtimeConversation('ws://model.example:8095/v1/realtime', { onAudio: (a) => audio.push(a), onResponseDone: (r) => done.push(r) }, WS);
  const p = c.connect({ instructions: 'Be brief.' });
  const ws = FakeWS.last;
  ws.emit({ ...created, session: { ...created.session, audio: { input: { format: { rate: 8000 } }, output: { format: { rate: 22050 } } } } });
  expect(await p).toEqual({ input: 8000, output: 22050 });
  expect(ws.sent[0]).toMatchObject({ type: 'session.update', session: { instructions: 'Be brief.', output_modalities: ['text', 'audio'] } });

  c.append('AAAA');
  c.respond();
  expect(ws.sent.slice(1).map((e) => e.type)).toEqual(['input_audio_buffer.append', 'input_audio_buffer.commit', 'response.create']);

  ws.emit({ type: 'response.created', response: { id: 'r1' } });
  ws.emit({ type: 'response.output_text.delta', response_id: 'r1', delta: 'Paris.' });
  ws.emit({ type: 'response.output_audio.delta', response_id: 'r1', delta: 'BBBB' });
  ws.emit({ type: 'response.done', response: { id: 'r1', status: 'completed', usage: { output_tokens: 42 } } });
  expect(audio).toEqual(['BBBB']);
  expect(done).toEqual([{ id: 'r1', text: 'Paris.', status: 'completed' }]);
  expect(c.used).toBeGreaterThan(42);
});

test('conversation: cancel drops the rest of the reply, including one not started yet', async () => {
  const audio: string[] = [];
  const done: any[] = [];
  const c = new RealtimeConversation('ws://x/v1/realtime', { onAudio: (a) => audio.push(a), onResponseDone: (r) => done.push(r) }, WS);
  const p = c.connect({ instructions: '' });
  const ws = FakeWS.last;
  ws.emit(created);
  await p;

  ws.emit({ type: 'response.created', response: { id: 'r1' } });
  ws.emit({ type: 'response.output_audio.delta', response_id: 'r1', delta: 'one' });
  c.cancel();
  ws.emit({ type: 'response.output_audio.delta', response_id: 'r1', delta: 'late' });
  ws.emit({ type: 'response.done', response: { id: 'r1', status: 'cancelled' } });
  expect(audio).toEqual(['one']);
  expect(done[0].status).toBe('cancelled');

  c.respond();
  c.cancel(); // before response.created
  ws.emit({ type: 'response.created', response: { id: 'r2' } });
  ws.emit({ type: 'response.output_audio.delta', response_id: 'r2', delta: 'nope' });
  ws.emit({ type: 'response.done', response: { id: 'r2', status: 'completed' } });
  expect(audio).toEqual(['one']);
  expect(done[1].status).toBe('cancelled');
  expect(ws.sent.filter((e) => e.type === 'response.cancel')).toHaveLength(3);
});

test('connect fails on an error before the session', async () => {
  const c = new RealtimeConversation('ws://x/v1/realtime', {}, WS);
  const p = c.connect({ instructions: '' });
  FakeWS.last.emit({ type: 'error', error: { message: 'busy' } });
  await expect(p).rejects.toThrow('busy');
});

test('transcriber: second socket with intent, keeps the longer of the final transcript and the deltas', async () => {
  const t = new RealtimeTranscriber('ws://x/v1/realtime', WS);
  const p = t.connect();
  const ws = FakeWS.last;
  expect(ws.url).toBe('ws://x/v1/realtime?intent=transcription');
  ws.emit({ type: 'session.created', session: {} });
  await p;

  t.append('AAAA');
  ws.emit({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'i1', delta: 'What is' });
  const heard = t.commit();
  ws.emit({ type: 'input_audio_buffer.committed', item_id: 'i1' });
  ws.emit({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'i1', delta: ' the capital of France?' });
  ws.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'i1', transcript: 'What is the capital' });
  expect(await heard).toBe('What is the capital of France?');
});

test('transcriber: timeout resolves with what arrived', async () => {
  jest.useFakeTimers();
  const t = new RealtimeTranscriber('ws://x/v1/realtime', WS);
  const p = t.connect();
  const ws = FakeWS.last;
  ws.emit({ type: 'session.created', session: {} });
  await p;
  const heard = t.commit(1000);
  ws.emit({ type: 'input_audio_buffer.committed', item_id: 'i9' });
  ws.emit({ type: 'conversation.item.input_audio_transcription.delta', item_id: 'i9', delta: 'hello' });
  jest.advanceTimersByTime(1000);
  expect(await heard).toBe('hello');
  jest.useRealTimers();
  await tick();
});
