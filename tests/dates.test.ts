import { groupChats } from '../src/lib/dates';

const c = (id: string, d: string, o: any = {}) => ({ id, folderId: null, title: id, pinned: false, createdAt: 0, updatedAt: new Date(d).getTime(), ...o });

test('groups by recency', () => {
  const now = new Date('2026-10-09T15:00:00');
  const g = groupChats(
    [
      c('a', '2026-10-09T09:00:00'),
      c('b', '2026-10-08T23:00:00'),
      c('c', '2026-10-04T10:00:00'),
      c('d', '2026-09-20T10:00:00'),
      c('e', '2026-07-02T10:00:00'),
      c('f', '2025-12-01T10:00:00'),
      c('p', '2026-01-01T00:00:00', { pinned: true }),
      c('x', '2026-10-09T10:00:00', { folderId: 'F' }),
    ],
    now,
  );
  expect(g.map((s) => [s.title, s.data.map((d) => d.id)])).toEqual([
    ['Pinned', ['p']],
    ['Today', ['a']],
    ['Yesterday', ['b']],
    ['Previous 7 days', ['c']],
    ['Previous 30 days', ['d']],
    ['July', ['e']],
    ['December 2025', ['f']],
  ]);
});

test('sorts newest first within a group and omits empty groups', () => {
  const now = new Date('2026-10-09T15:00:00');
  const g = groupChats([c('old', '2026-10-09T01:00:00'), c('new', '2026-10-09T14:00:00')], now);
  expect(g).toEqual([{ key: 'today', title: 'Today', data: [expect.objectContaining({ id: 'new' }), expect.objectContaining({ id: 'old' })] }]);
});
