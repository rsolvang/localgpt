import React from 'react';
import { Alert } from 'react-native';

import type { PrivateEntry } from '../src/lib/privateVault';

const mockAuthenticate = jest.fn(async () => ({ success: true }));
let mockEntries: PrivateEntry[] = [];
let mockVoiceEngine = 'pipeline';
const mockSave = jest.fn(async (entry: PrivateEntry) => {
  mockEntries = [entry, ...mockEntries.filter((e) => e.id !== entry.id)];
});
const mockRead = jest.fn(async () => ({ entries: mockEntries }));
const mockAppend = jest.fn(async (entry: PrivateEntry) => { mockEntries = [entry, ...mockEntries.filter((e) => e.id !== entry.id)]; });
const mockPublicRead = jest.fn(async () => { throw new Error('Private chats must not read public data'); });
const mockRemove = jest.fn(async (id: string) => { mockEntries = mockEntries.filter((e) => e.id !== id); });
const mockClear = jest.fn(() => { mockEntries = []; });
const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockDismissTo = jest.fn();
const mockStopSpeaking = jest.fn();
let mockSpeaking: string | null = null;
const mockBlur = new Set<() => void>();
const mockFocus = new Set<() => void>();
const mockNavigation = { addListener: (event: string, listener: () => void) => { const bucket = event === 'blur' ? mockBlur : mockFocus; bucket.add(listener); return () => bucket.delete(listener); } };
const mockAppState = { state: 'active', listeners: new Set<(state: string) => void>() };
const emitState = (state: string) => { mockAppState.state = state; for (const listener of mockAppState.listeners) listener(state); };
const mockStream = jest.fn<AsyncGenerator<unknown>, [unknown]>(async function* () { yield { type: 'content', text: 'A private reply' }; yield { type: 'done' }; });

// The Android build, where speech-to-speech calls have their full-duplex audio module.
jest.mock('expo', () => ({ ...jest.requireActual('expo'), requireOptionalNativeModule: (name: string) => (name === 'RealtimeAudio' ? {} : jest.requireActual('expo').requireOptionalNativeModule(name)) }));
jest.mock('@/components/call/CallScreen',() => ({ CallScreen: (props: unknown) => require('react').createElement('PrivateCall', props) }));
jest.mock('@/components/call/RealtimeCallScreen', () => ({ RealtimeCallScreen: (props: unknown) => require('react').createElement('PrivateRealtimeCall', props) }));
jest.mock('expo-router', () => ({ router: { replace: (...args: unknown[]) => mockReplace(...args), push: (...args: unknown[]) => mockPush(...args), dismissTo: (...args: unknown[]) => mockDismissTo(...args) }, useLocalSearchParams: () => ({ new: 'chat' }), usePathname: () => '/private', useIsFocused: () => true, useNavigation: () => mockNavigation }));
jest.mock('expo-local-authentication', () => ({ isEnrolledAsync: async () => true }));
jest.mock('@/components/AppLock', () => ({ authenticate: (...args: unknown[]) => mockAuthenticate(...(args as [])), noteTouch: () => {}, useLock: { subscribe: () => () => {} } }));
jest.mock('@/lib/privateStorage', () => ({
  privateStorage: { read: () => mockRead(), saveEntry: (e: PrivateEntry) => mockSave(e), appendEntry: (e: PrivateEntry) => mockAppend(e), removeEntry: (id: string) => mockRemove(id), clear: () => mockClear() },
  duressEnabled: async () => true,
  setDuressEnabled: async () => {},
}));
jest.mock('@/lib/llm', () => ({ streamChat: (request: unknown) => mockStream(request) }));
jest.mock('@/lib/chatEmbeddings', () => ({ ...jest.requireActual('@/lib/chatEmbeddings'), chatEmbeddings: () => ({ key: 'test', encode: async () => { throw new Error('offline'); } }) }));
jest.mock('@/lib/memories', () => ({ ...jest.requireActual('@/lib/memories'), memorySection: async () => 'Read-only saved preference' }));
jest.mock('@/lib/attachments', () => ({ readImageDataUri: async () => '', deleteAttachmentFiles: () => {} }));
jest.mock('@/store/app', () => ({ useApp: { getState: () => ({ db: { getAllAsync: () => mockPublicRead() }, chats: [], settings: { voiceEngine: mockVoiceEngine, speechToSpeechUrl: 'ws://model:8095/v1/realtime', serverUrl: 'http://model', systemPrompt: '', temperature: 0.5, memory: true, pastChats: true, searchProvider: 'off', imageUrl: '', browserUrl: '', codeUrl: '' }, server: { nCtx: 8192 } }) } }));
jest.mock('@/store/chat', () => ({ startNewChat: () => {} }));
jest.mock('@/lib/tts', () => ({ useTts: { getState: () => ({ playingKey: mockSpeaking }) }, stopSpeaking: () => mockStopSpeaking() }));
jest.mock('@/theme/useTheme', () => ({ ThemeOverride: require('react').createContext(null), PRIVATE_THEME: { dark: true, c: { bg: '#202124' } }, useTheme: () => ({ c: { bg: '#000', text: '#fff' }, t: {} }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
jest.mock('react-native-keyboard-controller', () => ({ KeyboardAvoidingView: 'KeyboardAvoidingView' }));
jest.mock('@/components/ui/PressableScale', () => ({ PressableScale: (props: unknown) => require('react').createElement('Pressable', props) }));
jest.mock('@/components/ui/IconButton', () => ({ IconButton: (props: unknown) => require('react').createElement('IconButton', props) }));
jest.mock('@/components/chat/Markdown', () => ({ Markdown: (props: unknown) => require('react').createElement('Markdown', props) }));
jest.mock('@/components/ui/Sheet', () => ({ SheetBackGuard: require('react').createContext(false), Sheet: (props: unknown) => require('react').createElement('Sheet', props) }));
jest.mock('@/components/chat/ChatHeader', () => ({ ChatHeader: ({ privateChat }: any) => require('react').createElement('Pressable', { accessibilityLabel: 'Back', onPress: privateChat.onBack, onLongPress: privateChat.onClear }) }));
jest.mock('@/components/chat/ChatFlow', () => ({ ChatFlow: (props: any) => {
  const R = require('react');
  const [text, setText] = R.useState('');
  return R.createElement('ChatFlow', props, props.header({ value: 0 }),
    R.createElement('TextInput', { accessibilityLabel: 'Private message', value: text, onChangeText: setText }),
    R.createElement('Pressable', { accessibilityLabel: props.live ? 'Stop' : 'Send', onPress: async () => { try { if (props.live) props.onStop(); else { await props.onSend(text, [], null); setText(''); } } catch {} } }));
} }));
jest.mock('lucide-react-native', () => ({ ArrowLeft: 'Icon', FingerprintPattern: 'Icon', Lock: 'Icon', Plus: 'Icon', Settings2: 'Icon' }));
jest.mock('react-native/Libraries/AppState/AppState', () => ({ __esModule: true, default: { get currentState() { return mockAppState.state; }, addEventListener: (_event: string, listener: (state: string) => void) => { mockAppState.listeners.add(listener); return { remove: () => mockAppState.listeners.delete(listener) }; } } }));

// eslint-disable-next-line import/first
import { PrivateScreen } from '../src/components/private/PrivateScreen';
// eslint-disable-next-line import/first
import PrivateRoute from '../src/app/private';
const { act, create } = require('react-test-renderer');
let screen: any;
const press = async (label: string) => {
  const button = screen.root.findAllByType('Pressable').find((node: any) => node.props.accessibilityLabel === label || node.findAll((child: any) => child.props.children === label).length) ?? screen.root.findAllByType('IconButton').find((node: any) => node.props.label === label);
  expect(button).toBeDefined();
  await act(async () => { await button.props.onPress(); });
};
const typeMessage = async (text: string) => act(async () => { screen.root.findAllByProps({ accessibilityLabel: 'Private message' })[0].props.onChangeText(text); });

beforeEach(async () => {
  mockVoiceEngine = 'pipeline';
  mockAppState.state = 'active'; mockDismissTo.mockClear(); mockPush.mockClear(); mockSpeaking = null; mockStopSpeaking.mockClear();
  mockEntries = [{ id: 'protected', kind: 'chat', title: 'Protected', text: '', references: [], updatedAt: 1, messages: [{ role: 'user', content: 'The protected detail' }] }];
  mockAuthenticate.mockReset().mockResolvedValue({ success: true });
  mockSave.mockClear();
  mockAppend.mockReset().mockImplementation(async (entry: PrivateEntry) => { mockEntries = [entry, ...mockEntries.filter((e) => e.id !== entry.id)]; });
  mockRead.mockClear(); mockPublicRead.mockClear();
  mockRemove.mockClear();
  mockClear.mockClear();
  mockReplace.mockClear();
  mockStream.mockClear();
  await act(async () => { screen = create(React.createElement(PrivateScreen)); });
});
afterEach(async () => { await act(async () => screen.unmount()); });

test('cancelled history authentication reveals no saved content and can be retried', async () => {
  mockAuthenticate.mockResolvedValueOnce({ success: false });
  await press('Unlock');
  expect(mockSave).not.toHaveBeenCalled();
  expect(mockEntries).toHaveLength(1);
  expect(JSON.stringify(screen.toJSON())).not.toContain('The protected detail');
  await press('Unlock');
  expect(screen.root.findAllByProps({ accessibilityLabel: 'Protected' }).length).toBeGreaterThan(0);
});

test('a fresh shortcut starts a replying private chat without authentication or loading any history', async () => {
  await act(async () => screen.unmount());
  await act(async () => { screen = create(React.createElement(PrivateRoute)); });
  await typeMessage('Summarize the protected detail'); await press('Send');
  expect(mockAuthenticate).not.toHaveBeenCalled();
  expect(mockRead).not.toHaveBeenCalled(); expect(mockSave).not.toHaveBeenCalled();
  expect(mockStream).toHaveBeenCalledTimes(1);
  const request = mockStream.mock.calls[0][0] as any;
  expect(request.messages[0].content).not.toContain('The protected detail');
  expect((request.tools ?? []).map((t: any) => t.function.name)).not.toContain('remember'); expect(mockPublicRead).not.toHaveBeenCalled();
  const saved = mockEntries.find((e) => e.id !== 'protected')!;
  expect(saved.messages).toEqual([expect.objectContaining({ role: 'user', content: 'Summarize the protected detail', status: 'done' }), expect.objectContaining({ role: 'assistant', content: 'A private reply', status: 'done' })]);
  expect(saved.references).toEqual([]);
  expect(JSON.stringify(screen.toJSON())).not.toMatch(/Private capture|New thought|References|Save privately/);
});

test('authenticated private chats automatically recall only other private chats without reauthenticating each send', async () => {
  await press('Unlock');
  await press('New private chat');
  expect(JSON.stringify(screen.toJSON())).not.toContain('References');
  await typeMessage('Summarize the protected detail');
  await press('Send');
  expect(mockAuthenticate).toHaveBeenCalledTimes(1);
  expect(mockStream).toHaveBeenCalledTimes(1);
  const request = mockStream.mock.calls[0][0] as any;
  expect(request.messages[0].content).toContain('The protected detail');
  expect((request.tools ?? []).map((t: any) => t.function.name)).not.toContain('remember');
  expect(mockPublicRead).not.toHaveBeenCalled();
});

test('a failed new-chat save keeps the draft and never sends an unsaved message to the model', async () => {
  await act(async () => screen.unmount());
  await act(async () => { screen = create(React.createElement(PrivateRoute)); });
  mockAppend.mockRejectedValueOnce(new Error('disk full'));
  await typeMessage('Keep my unsaved message'); await press('Send');
  expect(screen.root.findAllByProps({ accessibilityLabel: 'Private message' })[0].props.value).toBe('Keep my unsaved message');
  expect(mockStream).not.toHaveBeenCalled(); expect(mockRead).not.toHaveBeenCalled();
  await press('Send');
  expect(mockStream).toHaveBeenCalledTimes(1);
  expect(mockEntries.find((e) => e.id !== 'protected')?.messages).toHaveLength(2);
});

test('hold Back clears immediately and opens New Chat without a confirmation', async () => {
  await press('Unlock');
  await act(async () => { screen.root.findAllByType('Pressable').find((node: any) => node.props.accessibilityLabel === 'Back').props.onLongPress(); });
  expect(mockClear).toHaveBeenCalledTimes(1);
  expect(mockReplace).toHaveBeenCalledWith('/');
  expect(mockEntries).toEqual([]);
});

test('covering the route hides private data and requires a fresh unlock', async () => {
  await press('Unlock');
  await press('Protected');
  expect(JSON.stringify(screen.toJSON())).toContain('The protected detail');
  await act(async () => { for (const blur of mockBlur) blur(); });
  expect(JSON.stringify(screen.toJSON())).not.toContain('The protected detail');
  expect(JSON.stringify(screen.toJSON())).toContain('Unlock');
});

test('holding a compact private list row offers rename and delete, scoped to one encrypted chat', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockEntries.push({ ...mockEntries[0], id: 'other', title: 'Other private chat' });
  await press('Unlock');
  const row = () => screen.root.findAllByType('Pressable').find((node: any) => node.props.accessibilityLabel === 'Protected');
  expect(row().props.style.minHeight).toBe(56);
  await act(async () => row().props.onLongPress());
  await act(async () => alert.mock.calls.at(-1)?.[2]?.find((a) => a.text === 'Rename')?.onPress?.());
  await act(async () => screen.root.findAllByProps({ accessibilityLabel: 'Private chat name' })[0].props.onChangeText('Renamed private chat'));
  await press('Rename');
  expect(mockEntries.find((e) => e.id === 'protected')?.title).toBe('Renamed private chat');
  const renamed = screen.root.findAllByType('Pressable').find((node: any) => node.props.accessibilityLabel === 'Renamed private chat');
  await act(async () => renamed.props.onLongPress());
  await act(async () => alert.mock.calls.at(-1)?.[2]?.find((a) => a.text === 'Delete')?.onPress?.());
  expect(mockRemove).toHaveBeenCalledWith('protected');
  expect(mockRemove).toHaveBeenCalledTimes(1);
  expect(mockEntries.map((e) => e.id)).toEqual(['other']);
  alert.mockRestore();
});

test('native pickers cover the private chat without losing the session; ordinary backgrounding locks it', async () => {
  await act(async () => screen.unmount());
  await act(async () => { screen = create(React.createElement(PrivateRoute)); });
  const flow = screen.root.findByType('ChatFlow').props;
  let finish!: (value: string) => void;
  let pending!: Promise<string>;
  await act(async () => { pending = flow.session.runNative(() => { emitState('background'); return new Promise<string>((resolve) => { finish = resolve; }); }); });
  expect(screen.root.findAllByProps({ testID: 'private-cover' }).length).toBeGreaterThan(0);
  expect(flow.session.valid()).toBe(true);
  expect(mockDismissTo).not.toHaveBeenCalled();
  await act(async () => { emitState('active'); finish('chosen file'); await pending; });
  expect(screen.root.findAllByProps({ testID: 'private-cover' })).toHaveLength(0);
  expect(mockAuthenticate).not.toHaveBeenCalled();
  await act(async () => emitState('background'));
  expect(flow.session.valid()).toBe(false);
  expect(JSON.stringify(screen.toJSON())).toContain('Unlock');
});

test('opening the private browser auxiliary screen does not invalidate its owning chat', async () => {
  await act(async () => screen.unmount());
  await act(async () => { screen = create(React.createElement(PrivateRoute)); });
  const scope = screen.root.findByType('ChatFlow').props.session;
  await act(async () => { scope.openBrowser(); for (const blur of mockBlur) blur(); });
  expect(mockPush).toHaveBeenCalledWith('/browser'); expect(scope.valid()).toBe(true);
  expect(screen.root.findAllByProps({ testID: 'private-cover' }).length).toBeGreaterThan(0);
  await act(async () => { for (const focus of mockFocus) focus(); });
  expect(screen.root.findAllByProps({ testID: 'private-cover' })).toHaveLength(0);
  await act(async () => emitState('background'));
  expect(scope.valid()).toBe(false);
  expect(mockDismissTo).toHaveBeenCalledWith('/');
});

test('regenerating a private reply refreshes the active session scope for subsequent tools and pickers', async () => {
  await act(async () => screen.unmount());
  await act(async () => { screen = create(React.createElement(PrivateRoute)); });
  await typeMessage('Hello'); await press('Send');
  const before = screen.root.findByType('ChatFlow').props;
  const assistant = before.messages.find((m: any) => m.role === 'assistant');
  await act(async () => { before.onRegenerate(assistant); });
  const after = screen.root.findByType('ChatFlow').props;
  expect(before.session.valid()).toBe(false);
  expect(after.session.valid()).toBe(true);
  expect(mockStream).toHaveBeenCalledTimes(2);
  expect(after.messages.filter((m: any) => m.role === 'assistant')).toHaveLength(1);
});

test('locking private chats stops private speech while leaving regular-chat speech alone', async () => {
  mockSpeaking = 'private-reply';
  await act(async () => emitState('background'));
  expect(mockStopSpeaking).toHaveBeenCalledTimes(1);
  mockSpeaking = 'public-reply';
  await act(async () => emitState('active'));
  await act(async () => emitState('background'));
  expect(mockStopSpeaking).toHaveBeenCalledTimes(1);
});

test('locking during a reply preserves the visible partial reply as stopped private history', async () => {
  await act(async () => screen.unmount());
  await act(async () => { screen = create(React.createElement(PrivateRoute)); });
  mockStream.mockImplementationOnce(async function* (request: any) {
    yield { type: 'content', text: 'Visible partial reply' };
    await new Promise((_resolve, reject) => request.signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))));
  });
  await typeMessage('Run a private task'); await press('Send');
  expect(screen.root.findByType('ChatFlow').props.messages.at(-1).content).toBe('Visible partial reply');
  await act(async () => emitState('background'));
  const stored = mockEntries.find((e) => e.id !== 'protected');
  expect(stored?.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Visible partial reply', status: 'stopped' });
  expect(JSON.stringify(screen.toJSON())).not.toContain('Visible partial reply');
});


test('opening saved threads shares the history unlock until the app is left', async () => {
  await press('Unlock');
  await press('Protected');
  expect(JSON.stringify(screen.toJSON())).toContain('The protected detail');
  expect(mockAuthenticate).toHaveBeenCalledTimes(1);
});

test.each(['background', 'inactive'])('leaving private history for %s returns to the main app', async (state) => {
  await press('Unlock'); await press('Protected');
  await act(async () => emitState(state));
  expect(mockDismissTo).toHaveBeenCalledWith('/');
  expect(JSON.stringify(screen.toJSON())).not.toContain('The protected detail');
  await act(async () => emitState('active'));
  expect(mockAuthenticate).toHaveBeenCalledTimes(1);
});

test('biometric inactive transitions do not leave the private section', async () => {
  mockAuthenticate.mockImplementationOnce(async () => {
    emitState('inactive'); emitState('active'); return { success: true };
  });
  await press('Unlock');
  expect(mockDismissTo).not.toHaveBeenCalled();
  expect(screen.root.findAllByProps({ accessibilityLabel: 'Protected' }).length).toBeGreaterThan(0);
});


test('leaving during fingerprint authentication rejects its late success', async () => {
  let finish!: (value: { success: boolean }) => void;
  mockAuthenticate.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const button = screen.root.findAllByType('Pressable').find((node: any) => node.props.accessibilityLabel === 'Unlock');
  let pending!: Promise<void>;
  await act(async () => { pending = button.props.onPress(); });
  await act(async () => { emitState('background'); emitState('active'); finish({ success: true }); await pending; });
  expect(mockDismissTo).toHaveBeenCalledWith('/');
  expect(mockRead).not.toHaveBeenCalled();
  expect(JSON.stringify(screen.toJSON())).not.toContain('The protected detail');
});


test.each(['pending transcription', 'failed transcription', 'unsent transcript'])('%s keeps the private composer mounted when leaving the app', async () => {
  await act(async () => screen.unmount());
  await act(async () => { screen = create(React.createElement(PrivateRoute)); });
  const flow = screen.root.findByType('ChatFlow').props;
  await act(async () => flow.onUnsavedWorkChange(true));
  await act(async () => emitState('background'));
  expect(mockDismissTo).not.toHaveBeenCalled();
  expect(flow.session.valid()).toBe(true);
  expect(screen.root.findByType('ChatFlow').props.session.valid()).toBe(true);
  expect(screen.root.findAllByProps({ testID: 'private-cover' }).length).toBeGreaterThan(0);
  await act(async () => emitState('active'));
  expect(screen.root.findAllByProps({ testID: 'private-cover' })).toHaveLength(0);
  expect(mockAuthenticate).not.toHaveBeenCalled();
  await act(async () => screen.root.findByType('ChatFlow').props.onUnsavedWorkChange(false));
  await act(async () => emitState('background'));
  expect(mockDismissTo).toHaveBeenCalledWith('/');
});


test('Back, New Chat and History cannot discard a private recording or draft', async () => {
  await press('Unlock'); await press('Protected');
  const flow = screen.root.findByType('ChatFlow').props;
  await act(async () => flow.onUnsavedWorkChange(true));
  const header = flow.header({ value: 0 }).props.privateChat;
  await act(async () => { header.onBack(); header.onNew(); header.onHistory(); });
  expect(screen.root.findByType('ChatFlow').props.messages).toEqual(flow.messages);
  expect(flow.session.valid()).toBe(true);
  expect(mockReplace).not.toHaveBeenCalled();
  expect(JSON.stringify(screen.toJSON())).toContain('Send or discard');
});


test.each(['pipeline', 'realtime'])('private %s call saves turns only in the private vault', async (engine) => {
  mockVoiceEngine = engine;
  const callType = engine === 'realtime' ? 'PrivateRealtimeCall' : 'PrivateCall';
  await press('Unlock'); await press('Protected');
  await act(async () => screen.root.findByType('ChatFlow').props.onCall());
  const call = screen.root.findByType(callType).props.privateCall;
  await act(async () => call.saveTurn('Spoken secret', 'Private answer', false));
  expect(mockEntries[0].messages.slice(-2).map((m) => m.content)).toEqual(['Spoken secret', 'Private answer']);
  expect(mockPublicRead).not.toHaveBeenCalled();
  await act(async () => emitState('background'));
  expect(call.valid()).toBe(false);
  expect(screen.root.findAllByType(callType)).toHaveLength(0);
  await act(async () => call.saveTurn('Late secret', 'Late answer', false));
  expect(JSON.stringify(mockEntries)).not.toContain('Late secret');
});


test('private pipeline calls stream speech and retain consecutive turns without public history', async () => {
  await press('Unlock'); await press('Protected');
  await act(async () => screen.root.findByType('ChatFlow').props.onCall());
  const updates = jest.fn();
  await act(async () => screen.root.findByType('PrivateCall').props.privateCall.send('First spoken secret', updates));
  await act(async () => screen.root.findByType('PrivateCall').props.privateCall.send('Second spoken secret', updates));
  expect(updates).toHaveBeenCalled();
  expect(mockEntries[0].messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['The protected detail', 'First spoken secret', 'Second spoken secret']);
  const instructions = await screen.root.findByType('PrivateCall').props.privateCall.instructions();
  expect(instructions).toContain('Second spoken secret');
  expect(instructions).toContain('read-only');
  expect(mockPublicRead).not.toHaveBeenCalled();
  await act(async () => screen.root.findByType('PrivateCall').props.privateCall.end());
  expect(screen.root.findAllByType('PrivateCall')).toHaveLength(0);
  expect(screen.root.findByType('ChatFlow').props.messages.at(-1).content).toBe('A private reply');
});
