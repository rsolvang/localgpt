import { PrivateSession } from '../src/lib/privateSession';

test('locking invalidates pending biometric results and aborts a private model request', () => {
  const session = new PrivateSession();
  const lease = session.capture();
  const request = session.startRequest();
  session.invalidate();
  expect(session.valid(lease)).toBe(false);
  expect(request.signal.aborted).toBe(true);
  expect(session.valid(session.capture())).toBe(true);
});

test('overlapping edits run against the latest committed state instead of dropping a save', async () => {
  const session = new PrivateSession();
  let release!: () => void;
  let started!: () => void;
  const pause = new Promise<void>((resolve) => { release = resolve; });
  const running = new Promise<void>((resolve) => { started = resolve; });
  let entry = { text: 'old', references: [] as string[] };
  const first = session.enqueue(async () => { started(); await pause; entry = { ...entry, text: 'first' }; });
  await running;
  const second = session.enqueue(async () => { entry = { ...entry, references: [...entry.references, 'memory'] }; });
  const third = session.enqueue(async () => { entry = { ...entry, text: 'latest' }; });
  release();
  await Promise.all([first, second, third]);
  expect(entry).toEqual({ text: 'latest', references: ['memory'] });
});

test('a failed save does not discard later queued changes', async () => {
  const session = new PrivateSession();
  const first = session.enqueue(async () => { throw new Error('disk full'); });
  const second = session.enqueue(async () => 'saved');
  await expect(first).rejects.toThrow('disk full');
  await expect(second).resolves.toBe('saved');
});

test('lock cancels queued work and invalidates the result of an in-flight operation', async () => {
  const session = new PrivateSession();
  let release!: () => void;
  let started!: () => void;
  const running = new Promise<void>((resolve) => { started = resolve; });
  const first = session.enqueue(async () => { started(); await new Promise<void>((resolve) => { release = resolve; }); });
  await running;
  const next = jest.fn(async () => {});
  const second = session.enqueue(next);
  const firstResult = expect(first).rejects.toThrow('locked');
  const secondResult = expect(second).rejects.toThrow('locked');
  session.invalidate();
  release();
  await Promise.all([firstResult, secondResult]);
  expect(next).not.toHaveBeenCalled();
});
