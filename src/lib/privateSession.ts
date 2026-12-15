/** An async biometric result, load, or model reply cannot reopen a locked/cleared screen. */
export class PrivateSession {
  private revision = 0;
  private controller: AbortController | null = null;
  private pending: Promise<unknown> = Promise.resolve();
  capture() { return this.revision; }
  valid(revision: number) { return revision === this.revision; }
  invalidate() {
    this.revision++;
    this.controller?.abort();
    this.controller = null;
    this.pending = Promise.resolve();
  }
  /** Evaluate mutations when their turn arrives, against the latest committed entry. */
  enqueue<T>(operation: () => Promise<T>, revision = this.capture()): Promise<T> {
    const next = this.pending.then(async () => {
      if (!this.valid(revision)) throw new Error('Private session is locked.');
      const result = await operation();
      if (!this.valid(revision)) throw new Error('Private session is locked.');
      return result;
    });
    this.pending = next.catch(() => undefined);
    return next;
  }
  startRequest() {
    this.controller?.abort();
    this.controller = new AbortController();
    return this.controller;
  }
}
