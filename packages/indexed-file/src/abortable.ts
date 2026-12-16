// A source of records that a signal can stop, also while the source itself waits for its next record.

/**
 * Reads that end when the signal says so. Only the read that is pending now is held: a promise that every read waits
 * on would keep something of each of them until the end, and a file has millions of records.
 */
class AbortableReads {
  private stopPending: ((reason: unknown) => void) | null = null;
  private readonly onAbort = () => this.stopPending?.(this.signal.reason);

  constructor(private readonly signal: AbortSignal) {
    signal.addEventListener('abort', this.onAbort);
  }

  read<T>(start: () => T | Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.signal.throwIfAborted();
      this.stopPending = reject;
      Promise.resolve(start()).then(resolve, reject);
    });
  }

  close(): void {
    this.stopPending = null;
    this.signal.removeEventListener('abort', this.onAbort);
  }
}

/** Tells the source that no more is wanted, without waiting: it may be busy with a wait that never ends. */
function letGo(iterator: AsyncIterator<unknown> | Iterator<unknown>): void {
  void Promise.resolve()
    .then(() => iterator.return?.())
    .catch(() => {});
}

/** The items of `source`. An abort ends the loop over them with the reason of the signal, at once. */
export async function* abortable<T>(source: Iterable<T> | AsyncIterable<T>, signal: AbortSignal): AsyncGenerator<T> {
  signal.throwIfAborted();
  const reads = new AbortableReads(signal);
  let iterator: AsyncIterator<T> | Iterator<T> | null = null;
  let isDone = false;
  try {
    iterator = Symbol.asyncIterator in source ? source[Symbol.asyncIterator]() : source[Symbol.iterator]();
    const next = iterator.next.bind(iterator) as () => Promise<IteratorResult<T>> | IteratorResult<T>;
    for (;;) {
      const item = await reads.read(next);
      isDone = item.done === true;
      if (isDone) return;
      signal.throwIfAborted();
      yield item.value;
    }
  } finally {
    reads.close();
    if (iterator !== null && !isDone) {
      if (signal.aborted) letGo(iterator);
      else await iterator.return?.();
    }
  }
}
