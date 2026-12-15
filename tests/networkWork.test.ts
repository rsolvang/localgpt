import { retryRead, waitForRetry, withRequestDeadline } from '../src/lib/networkWork';

test('retrying an existing result stops at a permanent HTTP error', async () => {
  const read = jest.fn().mockRejectedValue(Object.assign(new Error('gone'), { status: 404 }));
  await expect(retryRead(read, new AbortController().signal, 0)).rejects.toThrow('gone');
  expect(read).toHaveBeenCalledTimes(1);
});

test('cancellation interrupts the retry wait without another request', async () => {
  const controller = new AbortController();
  const read = jest.fn().mockRejectedValue(new TypeError('offline'));
  const result = retryRead(read, controller.signal, 10000);
  await Promise.resolve();
  controller.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(read).toHaveBeenCalledTimes(1);
});

test('successful waits remove their abort listeners', async () => {
  const signal = new AbortController().signal;
  const remove = jest.spyOn(signal, 'removeEventListener');
  await waitForRetry(0, signal);
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
});

test('request completion clears its deadline and parent listener', async () => {
  jest.useFakeTimers();
  try {
    const signal = new AbortController().signal;
    const remove = jest.spyOn(signal, 'removeEventListener');
    await expect(withRequestDeadline(10000, signal, async () => 'done')).resolves.toBe('done');
    expect(jest.getTimerCount()).toBe(0);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  } finally { jest.useRealTimers(); }
});
