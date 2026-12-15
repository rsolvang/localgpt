import { draftTitle } from '../src/lib/title';

test('first line, collapsed whitespace, clipped at 40 chars', () => {
  expect(draftTitle('  What   is\tthe capital?\nmore')).toBe('What is the capital?');
  expect(draftTitle('a'.repeat(60))).toBe('a'.repeat(39) + '…');
});

test('falls back to the first attachment, then New chat', () => {
  expect(draftTitle('', [{ name: 'report.pdf' }])).toBe('report.pdf');
  expect(draftTitle('   ')).toBe('New chat');
});
