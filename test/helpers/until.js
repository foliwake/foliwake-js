// Waiting in tests for something that another side does.

const DEADLINE_MS = 5_000;

/**
 * Waits until `holds()` is true; fails with `what` when that takes too long. A test's own timeout marks the test as
 * failed but does not stop its code, so every wait needs an end of its own.
 */
export async function until(holds, what = String(holds), limitMs = DEADLINE_MS) {
  const end = performance.now() + limitMs;
  while (!holds()) {
    if (performance.now() > end) throw new Error(`waited ${limitMs} ms in vain for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
