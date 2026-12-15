import { TtsQueue } from '../src/lib/tts';

const mockRelease = jest.fn();
const mockKeep = jest.fn<() => void, unknown[]>(() => mockRelease);
const mockPlayers: any[] = [];
jest.mock('@/lib/chatBackground', () => ({ keepWorkRunning: (...args: unknown[]) => mockKeep(...args) }));
jest.mock('@/lib/audioMode', () => ({ setAudioMode: async () => {} }));
jest.mock('expo-speech', () => ({ speak: jest.fn(), stop: jest.fn() }));
jest.mock('expo-file-system', () => ({ Paths: { cache: 'file:///cache' }, File: class { uri = 'file:///clip.mp3'; create() {} write() {} delete() {} } }));
jest.mock('expo-audio', () => ({ createAudioPlayer: () => {
  const player = { setActiveForLockScreen: jest.fn(), addListener: (_: string, callback: unknown) => { player.finished = callback; }, finished: null as any, play: jest.fn(), pause: jest.fn(), remove: jest.fn(), release: jest.fn() };
  mockPlayers.push(player); return player;
} }));
const cfg = () => ({ engine: 'kokoro' as const, baseUrl: 'http://speech', voice: 'v', speed: 1 });
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
let realFetch: typeof fetch;
beforeEach(() => {
  mockKeep.mockClear(); mockRelease.mockClear(); mockPlayers.length = 0;
  realFetch = global.fetch;
  global.fetch = jest.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) })) as any;
});
afterEach(() => { global.fetch = realFetch; });

test('sentence handoff retains protection and lock-screen playback until the entire queue drains', async () => {
  const queue = new TtsQueue(cfg);
  queue.enqueue('One.'); queue.enqueue('Two.'); queue.finish();
  await flush();
  expect(mockKeep).toHaveBeenCalledTimes(1);
  expect(mockPlayers[0].setActiveForLockScreen).toHaveBeenCalledWith(true, { title: 'Read aloud', artist: 'localGPT' });
  mockPlayers[0].finished({ didJustFinish: true }); await flush();
  expect(mockRelease).not.toHaveBeenCalled();
  expect(mockPlayers[0].setActiveForLockScreen).toHaveBeenLastCalledWith(false);
  mockPlayers[1].finished({ didJustFinish: true }); await flush();
  expect(mockRelease).toHaveBeenCalledTimes(1);
  queue.stop();
  expect(mockRelease).toHaveBeenCalledTimes(1);
});

test('stopping during synthesis aborts the request and cannot start late playback', async () => {
  let signal!: AbortSignal;
  global.fetch = jest.fn((_: unknown, init: any) => {
    signal = init.signal;
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  }) as any;
  const queue = new TtsQueue(cfg);
  const onError = queue.onError = jest.fn();
  queue.enqueue('Pending.'); queue.stop(); await flush();
  expect(signal.aborted).toBe(true);
  expect(mockPlayers).toHaveLength(0);
  expect(mockRelease).toHaveBeenCalledTimes(1);
  expect(onError).not.toHaveBeenCalled();
});
