const aborted = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });

/** Removes the abort listener after every wait, including successful polls. */
export function waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(aborted());
    const onAbort = () => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); reject(aborted()); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Retry reads of an existing result. Never use this for starting a generation or executing a tool. */
export async function retryRead<T>(read: () => Promise<T>, signal: AbortSignal, retryMs = 1000, attempts = 4): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    if (signal.aborted) throw aborted();
    try { return await read(); } catch (error) {
      if (signal.aborted) throw aborted();
      const status = (error as { status?: number })?.status;
      if (attempt >= attempts || (status && status < 500 && status !== 408 && status !== 429)) throw error;
      await waitForRetry(retryMs, signal);
    }
  }
}

/** A request owns its deadline and removes it on success, failure, or cancellation. */
export function requestDeadline(ms: number, parent?: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, ms);
  parent?.addEventListener('abort', abort, { once: true });
  if (parent?.aborted) abort();
  return { signal: controller.signal, dispose: () => { clearTimeout(timer); parent?.removeEventListener('abort', abort); } };
}

export async function withRequestDeadline<T>(ms: number, parent: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const deadline = requestDeadline(ms, parent);
  try { return await work(deadline.signal); } finally { deadline.dispose(); }
}
