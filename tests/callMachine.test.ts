import { callReducer as r } from '../src/lib/callMachine';

const A = { engine: 'android' as const };
const W = { engine: 'whisper' as const };

test('happy path android', () => {
  let s = r('connecting', { type: 'ready' }, A);
  expect(s).toBe('listening');
  s = r(s, { type: 'speechEnd', text: 'hi' }, A);
  expect(s).toBe('thinking');
  s = r(s, { type: 'firstAudio' }, A);
  expect(s).toBe('speaking');
  s = r(s, { type: 'ttsDrained' }, A);
  expect(s).toBe('listening');
});

test('android speechEnd with nothing said keeps listening', () => {
  expect(r('listening', { type: 'speechEnd', text: '  ' }, A)).toBe('listening');
});

test('whisper transcribes first and empty goes back to listening', () => {
  expect(r('listening', { type: 'speechEnd', text: '' }, W)).toBe('transcribing');
  expect(r('transcribing', { type: 'transcribed', text: '  ' }, W)).toBe('listening');
  expect(r('transcribing', { type: 'transcribed', text: 'yo' }, W)).toBe('thinking');
});

test('interrupt', () => {
  expect(r('speaking', { type: 'tapOrb' }, A)).toBe('listening');
  expect(r('thinking', { type: 'tapOrb' }, A)).toBe('listening');
  expect(r('listening', { type: 'tapOrb' }, A)).toBe('listening');
});

test('errors and retry', () => {
  expect(r('thinking', { type: 'fail', message: 'x' }, A)).toBe('error');
  expect(r('error', { type: 'retry' }, A)).toBe('listening');
  expect(r('error', { type: 'speechEnd', text: 'x' }, A)).toBe('error');
});

test('a reply with nothing to say drains straight back to listening', () => {
  expect(r('thinking', { type: 'ttsDrained' }, A)).toBe('listening');
});
