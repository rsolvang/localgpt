import { createSentenceStream, splitSentences } from '../src/lib/sentences';
import { toSpeakable } from '../src/lib/speechText';

test('toSpeakable', () => {
  expect(toSpeakable('# Title\n**Bold** see [docs](https://x.com/a) [2].\n```js\nx()\n```\nVisit https://www.bbc.co.uk/news now.')).toBe(
    'Title. Bold see docs. (code omitted). Visit bbc.co.uk now.',
  );
});

test('toSpeakable strips lists, quotes, inline code and cite links', () => {
  expect(toSpeakable('- one\n- two\n> quoted `code` [1](cite:1)')).toBe('one. two. quoted code');
});

test('splitSentences handles abbreviations and decimals', () => {
  expect(splitSentences('Dr. Smith paid $3.50 for it, e.g. tea. Then he left! Did he? Yes.')).toEqual([
    'Dr. Smith paid $3.50 for it, e.g. tea.',
    'Then he left! Did he?',
    'Yes.',
  ]);
});

test('stream emits sentences as they complete', () => {
  const s = createSentenceStream();
  expect(s.push('Hello there, this is the first sentence')).toEqual([]);
  expect(s.push('. And here comes the second one.')).toEqual(['Hello there, this is the first sentence.']);
  expect(s.flush()).toEqual(['And here comes the second one.']);
});

test('newlines end sentences (list items)', () => {
  expect(splitSentences('First item is here\nSecond item is here')).toEqual(['First item is here', 'Second item is here']);
});

test('stream token by token yields same sentences as batch', () => {
  const text = 'It is 3.5 degrees outside today. Wear a coat, Mr. Brown! The wind is strong.';
  const s = createSentenceStream();
  const out: string[] = [];
  for (const ch of text.match(/.{1,3}/gs)!) out.push(...s.push(ch));
  out.push(...s.flush());
  expect(out).toEqual(splitSentences(text));
});

test('toSpeakable strips bold/italic, even multi-line or unbalanced', () => {
  expect(toSpeakable('**Key point**\nUse **fast mode** and *this* but not **half')).toBe('Key point. Use fast mode and this but not half');
});
