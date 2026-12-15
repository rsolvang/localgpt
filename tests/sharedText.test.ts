import { sharedText } from '../src/lib/sharedText';

test('a trailing shared link gets a fresh line so typing never extends the URL', () => {
  expect(sharedText('  https://youtu.be/abc?si=1 \n')).toBe('https://youtu.be/abc?si=1\n\n');
  expect(sharedText('Cool video\nhttps://x.com/a/status/1')).toBe('Cool video\nhttps://x.com/a/status/1\n\n');
});

test('plain shared text is only trimmed', () => {
  expect(sharedText('  just a quote ')).toBe('just a quote');
  expect(sharedText('see https://a.com for more')).toBe('see https://a.com for more');
});
