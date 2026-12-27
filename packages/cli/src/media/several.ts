// Work on many things with a few at a time: the server is not asked more at once than a person with some tabs asks.

/**
 * Runs `work` on each of `all`, at most `width` at once, begun in order. When one throws, no other is begun, those
 * under way are waited for, and the first failure is thrown.
 */
export async function eachOf<T>(all: readonly T[], width: number, work: (each: T) => Promise<void>): Promise<void> {
  const failures: unknown[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < all.length && failures.length === 0) {
      const each = all[next] as T;
      next += 1;
      await work(each).catch((error: unknown) => failures.push(error));
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, all.length) }, worker));
  if (failures.length > 0) throw failures[0];
}
