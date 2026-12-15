// Reads that several callers may want at once: each runs once, everyone waits for it with their own signal, and it
// is aborted when the last one has gone.

interface Read {
  promise: Promise<unknown>;
  controller: AbortController;
  waiters: number;
  settled: boolean;
}

export class SharedReads {
  private readonly reads = new Map<number, Read>();

  /**
   * The result of the read with this `id`; `start` begins it when none is running. The same id must always mean the
   * same read. Aborting `signal` ends this caller's wait only.
   */
  join<T>(id: number, signal: AbortSignal | undefined, start: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const read = this.reads.get(id) ?? this.begin(id, start);
    return this.wait(id, read, signal) as Promise<T>;
  }

  private begin(id: number, start: (signal: AbortSignal) => Promise<unknown>): Read {
    const controller = new AbortController();
    const read: Read = { promise: start(controller.signal), controller, waiters: 0, settled: false };
    this.reads.set(id, read);
    const settle = () => {
      read.settled = true;
      this.forget(id, read);
    };
    read.promise.then(settle, settle);
    return read;
  }

  private wait(id: number, read: Read, signal: AbortSignal | undefined): Promise<unknown> {
    read.waiters += 1;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        reject(signal!.reason);
        this.leave(id, read);
      };
      const stopListening = () => signal?.removeEventListener('abort', onAbort);
      signal?.addEventListener('abort', onAbort, { once: true });
      read.promise.then(resolve, reject).finally(stopListening);
    });
  }

  /** The read is forgotten before it is aborted: a caller that comes next starts a new one. */
  private leave(id: number, read: Read): void {
    read.waiters -= 1;
    if (read.waiters > 0 || read.settled) return;
    this.forget(id, read);
    read.controller.abort();
  }

  private forget(id: number, read: Read): void {
    if (this.reads.get(id) === read) this.reads.delete(id);
  }
}
