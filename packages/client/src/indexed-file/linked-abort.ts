/**
 * Runs `task` with a signal of its own, which ends with `signal`, when `task` is over (what it left running is aborted)
 * and, if given, after `limitMs`.
 */
export async function withLinkedAbort<T>(
  signal: AbortSignal | undefined,
  task: (signal: AbortSignal) => Promise<T>,
  limitMs?: number,
): Promise<T> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', abort, { once: true });
  const timer = limitMs === undefined ? undefined : setTimeout(() => controller.abort(), limitMs);
  try {
    return await task(controller.signal);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    controller.abort();
  }
}
