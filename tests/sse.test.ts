import { createSSEParser } from '../src/lib/sse';

const collect = (chunks: string[]) => {
  const out: string[] = [];
  const p = createSSEParser((d) => out.push(d));
  chunks.forEach((c) => p.push(c));
  p.end();
  return out;
};

test('parses events split across chunks', () => {
  expect(collect(['data: {"a"', ':1}\n\ndata: [DO', 'NE]\n\n'])).toEqual(['{"a":1}', '[DONE]']);
});

test('handles CRLF, comments and multi-line data', () => {
  expect(collect([': ping\r\n\r\ndata: x\r\ndata: y\r\n\r\n'])).toEqual(['x\ny']);
});

test('flushes trailing event without blank line on end', () => {
  expect(collect(['data: last'])).toEqual(['last']);
});

test('CRLF split between chunks', () => {
  expect(collect(['data: a\r', '\n\r\n'])).toEqual(['a']);
});
