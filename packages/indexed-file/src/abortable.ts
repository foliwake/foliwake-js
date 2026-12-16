// A source of records that a signal can stop, also while the source itself waits for its next record.

/** Ends with the reason of the signal, or never. `forget` takes the listener away. */
function untilAborted(signal: AbortSignal): { aborted: Promise<never>; forget: () => void } {
  const { promise, reject } = Promise.withResolvers<never>();
  const onAbort = () => reject(signal.reason as Error);
  signal.addEventListener('abort', onAbort, { once: true });
  promise.catch(() => {}); // nobody may be waiting when it comes
  return { aborted: promise, forget: () => signal.removeEventListener('abort', onAbort) };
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
  const iterator = Symbol.asyncIterator in source ? source[Symbol.asyncIterator]() : source[Symbol.iterator]();
  const { aborted, forget } = untilAborted(signal);
  let isDone = false;
  try {
    for (;;) {
      const next = await Promise.race([iterator.next(), aborted]);
      isDone = next.done === true;
      if (isDone) return;
      signal.throwIfAborted();
      yield next.value as T;
    }
  } finally {
    forget();
    if (!isDone && signal.aborted) letGo(iterator);
    else if (!isDone) await iterator.return?.();
  }
}
