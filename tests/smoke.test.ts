import { tokens } from '../src/theme/tokens';

test('dark and light palettes define the same keys', () => {
  expect(Object.keys(tokens.dark).sort()).toEqual(Object.keys(tokens.light).sort());
});
