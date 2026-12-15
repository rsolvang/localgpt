import { createThinkSplitter } from '../src/lib/think';

const run = (chunks: string[]) => {
  const s = createThinkSplitter();
  let content = '';
  let reasoning = '';
  for (const ch of chunks) {
    const o = s.push(ch);
    content += o.content;
    reasoning += o.reasoning;
  }
  const e = s.end();
  return { content: content + e.content, reasoning: reasoning + e.reasoning };
};

test('think tag split across chunks', () => {
  expect(run(['<thi', 'nk>plan', ' it</th', 'ink>\n\nHello'])).toEqual({ reasoning: 'plan it', content: 'Hello' });
});

test('no think tag passes through', () => {
  expect(run(['Hel', 'lo <b>'])).toEqual({ reasoning: '', content: 'Hello <b>' });
});

test('think tag after content is literal', () => {
  expect(run(['Use <think> tags'])).toEqual({ reasoning: '', content: 'Use <think> tags' });
});

test('unterminated think at end is reasoning', () => {
  expect(run(['<think>still going'])).toEqual({ reasoning: 'still going', content: '' });
});

test('lone "<" at start that never becomes think is content', () => {
  expect(run(['<', 'b>bold'])).toEqual({ reasoning: '', content: '<b>bold' });
});
