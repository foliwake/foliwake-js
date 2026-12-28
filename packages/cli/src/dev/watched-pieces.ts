// A file that comes over a network, as long as something comes: each wait for its next piece has a limit, the whole has
// none, and the time a reader takes for a piece does not count. Ported from the engine (foliwake/foliwake), which this
// package cannot import: src/shared/idle-watch.ts, src/shared/watched-pieces.ts, and `piecesOf` of
// packages/versioned-repository/src/store/stream-pieces.ts. Keep them in step.

/** `work`, or the reason of `signal` once it is aborted, whether `work` ever settles or not. */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    const settled = () => signal.removeEventListener('abort', stop);
    work.then(resolve, reject).finally(settled);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

/** The limit of each wait of one piece of work, and its end when the one who asked is gone. */
export class IdleWatch {
  /** Aborted when the work has to end: with the reason of `gone`, or a TimeoutError when nothing came in time. */
  readonly signal: AbortSignal;
  readonly #idle = new AbortController();
  readonly #idleMs: number;

  constructor(gone: AbortSignal, idleMs: number) {
    this.signal = AbortSignal.any([gone, this.#idle.signal]);
    this.#idleMs = idleMs;
  }

  /** Waits for `work`, begun by the call; one wait at a time. */
  async during<T>(begin: () => Promise<T>): Promise<T> {
    this.signal.throwIfAborted();
    const late = () => this.#idle.abort(new DOMException('nothing came', 'TimeoutError'));
    const timer = setTimeout(late, this.#idleMs);
    try {
      return await unlessAborted(begin(), this.signal);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** The pieces of a body in order. Whatever ends the reading cancels the body, and does not wait for that. */
export async function* watchedPieces(body: ReadableStream<Uint8Array>, watch: IdleWatch): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await watch.during(() => reader.read());
      if (done) return;
      yield value;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}
