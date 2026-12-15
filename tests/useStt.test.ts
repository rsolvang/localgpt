import React from 'react';
import { useStt } from '../src/components/useStt';
const mockStart = jest.fn();
const mockStop = jest.fn();
const mockCancel = jest.fn();
jest.mock('@/lib/stt', () => ({ WHISPER_RECORDING: {}, startStt: (...args: unknown[]) => mockStart(...args), warmWhisper: async () => {} }));
jest.mock('expo-audio', () => ({ useAudioRecorder: () => ({}) }));
jest.mock('expo-file-system', () => ({ File: class { delete() {} } }));
jest.mock('react-native-reanimated', () => ({ useSharedValue: () => ({ set: () => {} }) }));
jest.mock('@/store/app', () => ({ useApp: (select: any) => select({ settings: { sttEngine: 'whisper', whisperUrl: 'http://speech' } }) }));
jest.mock('@/store/ui', () => ({ toast: jest.fn() }));
const { act, create } = require('react-test-renderer');
let hook: ReturnType<typeof useStt>;
let screen: any;
function Harness() { hook = useStt({ keepFailed: true, background: true }); return null; }
beforeEach(async () => {
  mockStart.mockReset().mockResolvedValue({ stop: mockStop, cancel: mockCancel });
  mockStop.mockReset(); mockCancel.mockClear();
  await act(async () => { screen = create(React.createElement(Harness)); });
});
afterEach(async () => { await act(async () => screen.unmount()); });

test('cancelling while microphone preparation is pending discards the late session', async () => {
  let finish!: (session: unknown) => void;
  mockStart.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  let pending!: Promise<boolean>;
  await act(async () => { pending = hook.start(); });
  await act(async () => hook.cancel());
  await act(async () => finish({ stop: mockStop, cancel: mockCancel }));
  expect(await pending).toBe(false);
  expect(mockCancel).toHaveBeenCalled();
  expect(hook.state).toBe('idle');
});

test('a cancelled transcription cannot overwrite a new dictation session', async () => {
  let finish!: (text: string) => void;
  mockStop.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => { await hook.start(); });
  let transcript!: Promise<string>;
  await act(async () => { transcript = hook.stop(); });
  const signal = mockStart.mock.calls[0][2].signal;
  await act(async () => { hook.cancel(); await hook.start(); });
  expect(signal.aborted).toBe(true);
  await act(async () => finish('Late old transcript'));
  expect(await transcript).toBe('');
  expect(hook.state).toBe('listening');
});

test('unmount cancels a pending transcription', async () => {
  let finish!: (text: string) => void;
  mockStop.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => { await hook.start(); });
  let transcript!: Promise<string>;
  await act(async () => { transcript = hook.stop(); });
  await act(async () => screen.unmount());
  await act(async () => finish('After unmount'));
  expect(await transcript).toBe('');
  expect(mockCancel).toHaveBeenCalled();
});
