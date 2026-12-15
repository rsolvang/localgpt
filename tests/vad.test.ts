import { createVad, dbToLevel } from '../src/lib/vad';

const run = (samples: [number, number][], o = {}) => {
  const v = createVad(o);
  return samples.map(([db, t]) => v.feed(db, t));
};

test('ends after silence following speech', () => {
  // onset confirmed after minSpeechMs (250): loud at 100 → speaking at 400; last loud 400 → end at ≥2300
  const s: [number, number][] = [[-60, 0], [-30, 100], [-30, 400], [-60, 500], [-60, 1500], [-60, 2400]];
  expect(run(s)).toEqual(['idle', 'idle', 'speaking', 'speaking', 'speaking', 'end']);
});

test('silence without speech never ends', () => {
  expect(run([[-60, 0], [-60, 5000]])).toEqual(['idle', 'idle']);
});

test('blip shorter than minSpeech is ignored', () => {
  expect(run([[-30, 0], [-60, 100], [-60, 2000]])).toEqual(['idle', 'idle', 'idle']);
});

test('timeout caps utterance', () => {
  // quiet room first so the floor is known, then talking that never pauses for a minute
  expect(run([[-60, 0], [-30, 100], [-30, 400], [-30, 61000]]).at(-1)).toBe('timeout');
});

test('heardSpeech reflects confirmed speech', () => {
  const v = createVad();
  v.feed(-60, 0);
  v.feed(-30, 50);
  expect(v.heardSpeech()).toBe(false);
  v.feed(-30, 350);
  expect(v.heardSpeech()).toBe(true);
});

test('dbToLevel', () => {
  expect(dbToLevel(-80)).toBe(0);
  expect(dbToLevel(0)).toBe(1);
  expect(dbToLevel(-30)).toBeGreaterThan(0.3);
});

test('noisy room: speech is judged relative to the ambient floor', () => {
  // ambient -38 dB (louder than the -45 default) for 1s, speech at -15 dB, then back to ambient
  const s: [number, number][] = [];
  let t = 0;
  for (; t < 1000; t += 80) s.push([-38, t]);
  for (; t < 2000; t += 80) s.push([-15, t]);
  for (; t < 4400; t += 80) s.push([-38, t]);
  const out = run(s);
  expect(out).toContain('speaking');
  expect(out.at(-1)).toBe('end');
});

test('soft trailing words (above the hold margin) do not count as silence', () => {
  // ambient -40: onset needs > -28, but once speaking -31 (floor + 9) keeps the turn open past silenceMs
  const s: [number, number][] = [[-40, 0], [-15, 100], [-15, 400]];
  for (let t = 480; t < 3000; t += 80) s.push([-31, t]);
  expect(run(s).at(-1)).toBe('speaking');
});

test('constant loud signal (no dynamics) is never treated as speech', () => {
  const s: [number, number][] = [];
  for (let t = 0; t < 4000; t += 80) s.push([0, t]);
  expect(run(s).every((x) => x === 'idle')).toBe(true);
});
