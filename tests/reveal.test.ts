import { nextReveal } from '../src/lib/reveal';

test('reveals at least 1 char per frame and catches up with backlog', () => {
  expect(nextReveal(0, 5, 16, true)).toBeGreaterThanOrEqual(1);
  const slow = nextReveal(0, 40, 16, true);
  const fast = nextReveal(0, 4000, 16, true);
  expect(fast).toBeGreaterThan(slow * 10);
});

test('never overshoots and finishes quickly when stream ended', () => {
  expect(nextReveal(10, 12, 16, true)).toBeLessThanOrEqual(12);
  let s = 0;
  for (let i = 0; i < 20; i++) s = nextReveal(s, 3000, 16, false);
  expect(s).toBe(3000);
});

test('steady stream at ~110 tok/s stays close behind', () => {
  // ~440 chars/s arriving; after 1s of 60fps frames the reveal should lag < 150 chars
  let shown = 0;
  let target = 0;
  for (let f = 0; f < 60; f++) {
    target += 440 / 60;
    shown = nextReveal(shown, Math.floor(target), 16.7, true);
  }
  expect(Math.floor(target) - shown).toBeLessThan(150);
});
