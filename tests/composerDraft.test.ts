import React from 'react';

const mockChanged = jest.fn();
let mockSttState = 'idle';
const mockTranscribe = jest.fn();
const mockSend = jest.fn(async () => {});
jest.mock('@/components/useStt', () => ({ useStt: () => ({ state: mockSttState, holding: () => mockSttState === 'failed' }) }));
jest.mock('expo-router', () => ({ useIsFocused: () => true }));
jest.mock('@/store/app', () => ({ useApp: Object.assign((select: any) => select({ ready: false, settings: {}, server: {} }), { getState: () => ({ settings: { whisperUrl: 'http://speech' } }) }) }));
jest.mock('@/components/useShareIntake', () => ({ useSharedInbox: () => null }));
jest.mock('@/theme/useTheme', () => ({ useTheme: () => ({ c: { accent: '#000' }, t: {} }) }));
jest.mock('@/lib/haptics', () => ({ hx: { error: () => {} } }));
jest.mock('@/store/ui', () => ({ toast: () => {} }));
jest.mock('@/pdf/PdfWorker', () => ({ pdfApi: {} }));
jest.mock('@/lib/stt', () => ({ transcribeFile: (...args: unknown[]) => mockTranscribe(...args) }));
jest.mock('@/lib/attachments', () => ({ pickFiles: async () => [{ uri: 'file:///take.m4a', name: 'take.m4a', mime: 'audio/mp4', size: 10 }], inCache: () => false, deleteAttachmentFiles: () => {} }));
jest.mock('expo-file-system', () => ({ Paths: { cache: 'file:///cache/' }, File: class { uri = 'file:///cache/take.m4a'; copy() {} } }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
jest.mock('lucide-react-native', () => ({ ImageIcon: 'Icon', Mic: 'Icon', Plus: 'Icon' }));
jest.mock('@/components/ui/IconButton', () => ({ IconButton: 'IconButton' }));
jest.mock('@/components/composer/ActionButton', () => ({ ActionButton: 'ActionButton' }));
jest.mock('@/components/composer/AttachmentTray', () => ({ AttachmentTray: 'AttachmentTray' }));
jest.mock('@/components/composer/AttachSheet', () => ({ AttachSheet: 'AttachSheet' }));
jest.mock('@/components/composer/DictationBar', () => ({ DictationBar: 'DictationBar' }));
jest.mock('@/components/composer/ToolChip', () => ({ ToolChip: 'ToolChip' }));

// eslint-disable-next-line import/first
import { Composer } from '../src/components/composer/Composer';
const { act, create } = require('react-test-renderer');
let screen: any;
const render = () => React.createElement(Composer, { streaming: false, keyboardOpen: false, onSend: mockSend, onStop: () => {}, onUnsavedWorkChange: mockChanged });
beforeEach(async () => { mockSttState = 'idle'; mockChanged.mockClear(); mockSend.mockReset().mockResolvedValue(undefined); await act(async () => { screen = create(render()); }); });
afterEach(async () => { await act(async () => screen.unmount()); });

test.each(['listening', 'transcribing', 'failed'])('%s dictation protects the private composer', async (state) => {
  expect(mockChanged).toHaveBeenLastCalledWith(false);
  mockSttState = state;
  await act(async () => screen.update(render()));
  expect(mockChanged).toHaveBeenLastCalledWith(true);
});

test('an audio import stays protected through pending transcription, failure, retry and unsent text', async () => {
  let reject!: (error: Error) => void;
  mockTranscribe.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  await act(async () => screen.root.findByType('AttachSheet').props.onPick('files'));
  expect(mockChanged).toHaveBeenLastCalledWith(true);
  await act(async () => reject(new Error('offline')));
  const clip = screen.root.findByType('AttachmentTray').props.clips[0];
  expect(clip.status).toBe('error');
  expect(mockChanged).toHaveBeenLastCalledWith(true);
  mockTranscribe.mockResolvedValueOnce('My recorded words');
  await act(async () => screen.root.findByType('AttachmentTray').props.onRetry(clip));
  expect(screen.root.findByProps({ accessibilityLabel: 'Message' }).props.value).toBe('My recorded words');
  expect(mockChanged).toHaveBeenLastCalledWith(true);
  mockSend.mockRejectedValueOnce(new Error('disk full'));
  await act(async () => screen.root.findByType('ActionButton').props.onPress());
  expect(mockChanged).toHaveBeenLastCalledWith(true);
  expect(screen.root.findByProps({ accessibilityLabel: 'Message' }).props.value).toBe('My recorded words');
  await act(async () => screen.root.findByType('ActionButton').props.onPress());
  expect(mockChanged).toHaveBeenLastCalledWith(false);
});
