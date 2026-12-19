import { parseArgs, prettyArgs, toolLabel, toolSummary } from '../src/lib/toolLabels';

test('labels each tool by what it did, or is doing', () => {
  expect(toolLabel({ name: 'web_search', args: '{"query":"rain"}' })).toEqual({ kind: 'search', title: 'Searched the web', detail: 'rain' });
  expect(toolLabel({ name: 'web_search', args: '{"query":"rain"}' }, true).title).toBe('Searching the web');
  expect(toolLabel({ name: 'fetch_url', args: '{"url":"https://www.example.com/a"}' }).detail).toMatch(/example\.com/);
  expect(toolLabel({ name: 'mystery', args: '' }).title).toBe('Used mystery');
  expect(toolLabel({ name: 'read_chat', args: '{"id":"x"}' })).toEqual({ kind: 'pastChats', title: 'Read a past chat' });
  expect(toolLabel({ name: 'list_chats', args: '{}' }, true).title).toBe('Listing recent chats');
  expect(toolLabel({ name: 'start_chat', args: '{"message":"Plan Rome","title":"Rome trip"}' })).toEqual({ kind: 'newChat', title: 'Started a new chat', detail: 'Rome trip' });
});

test('tolerates truncated JSON from local models', () => {
  expect(parseArgs('{"query": "half a que')).toEqual({ query: 'half a que' });
  expect(prettyArgs('not json')).toBe('not json');
  expect(prettyArgs('{"a":1}')).toBe('{\n  "a": 1\n}');
});

test('summarizes a set of calls', () => {
  expect(toolSummary([{ name: 'remember', args: '{}' }])).toBe('Saved to memory');
  expect(toolSummary([{ name: 'web_search', args: '{}' }, { name: 'fetch_url', args: '{}' }])).toBe('Used 2 tools');
});
