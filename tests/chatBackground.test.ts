const mockStart = jest.fn();
const mockStop = jest.fn();
let mockAvailable = true;
jest.mock('expo', () => ({
  requireOptionalNativeModule: () => mockAvailable ? { start: mockStart, stop: mockStop } : null,
}));

beforeEach(() => {
  jest.resetModules();
  mockStart.mockReset();
  mockStop.mockReset();
  mockAvailable = true;
});

test('concurrent replies share protection until the last reply settles; cleanup is idempotent', () => {
  const { keepReplyRunning } = require('../src/lib/chatBackground');
  const first = keepReplyRunning();
  const second = keepReplyRunning();
  expect(mockStart).toHaveBeenCalledTimes(2);
  first();
  first();
  expect(mockStop).not.toHaveBeenCalled();
  second();
  second();
  expect(mockStop).toHaveBeenCalledTimes(1);
  keepReplyRunning()();
  expect(mockStart).toHaveBeenCalledTimes(4);
  expect(mockStop).toHaveBeenCalledTimes(2);
});

test('unsupported binaries keep normal chat functional', () => {
  mockAvailable = false;
  const { keepReplyRunning } = require('../src/lib/chatBackground');
  expect(() => keepReplyRunning()()).not.toThrow();
  expect(mockStart).not.toHaveBeenCalled();
});

test('a denied service start does not break chat or prevent the next turn trying again', () => {
  mockStart.mockImplementationOnce(() => { throw new Error('Background start denied'); });
  const { keepReplyRunning } = require('../src/lib/chatBackground');
  expect(() => keepReplyRunning()()).not.toThrow();
  keepReplyRunning()();
  expect(mockStart).toHaveBeenCalledTimes(2);
});

test('overlapping data, playback and microphone work uses matching types and restores the remaining work', () => {
  const { keepWorkRunning } = require('../src/lib/chatBackground');
  const data = keepWorkRunning('Transcribing');
  expect(mockStart).toHaveBeenLastCalledWith(1, 'Transcribing');
  const playback = keepWorkRunning('Reading', 'playback');
  const microphone = keepWorkRunning('Recording', 'microphone');
  expect(mockStart).toHaveBeenLastCalledWith(7, 'Recording');
  data(); microphone();
  expect(mockStart).toHaveBeenLastCalledWith(2, 'Reading');
  expect(mockStop).not.toHaveBeenCalled();
  playback();
  expect(mockStop).toHaveBeenCalledTimes(1);
});

test('async work releases protection on failure', async () => {
  const { withBackgroundWork } = require('../src/lib/chatBackground');
  await expect(withBackgroundWork('Upload', async () => { throw new Error('offline'); })).rejects.toThrow('offline');
  expect(mockStop).toHaveBeenCalledTimes(1);
});
