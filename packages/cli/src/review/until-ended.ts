// The catalog as a review asks it: once the review ended, nothing that runs or waits keeps the command alive.
import type { Catalog } from '../media/add-item.js';
import { createRemoteCaller } from '../remote/remote-caller.js';

type Fetch = typeof globalThis.fetch;

/** `fetch` whose requests end with `signal`, besides what else ends them. */
const endedBy =
  (fetch: Fetch, signal: AbortSignal): Fetch =>
  (input, init) => {
    const own = init?.signal;
    return fetch(input, { ...init, signal: own ? AbortSignal.any([own, signal]) : signal });
  };

/** The same; but a request that `signal` ended has no outcome at all, so that nobody sends it again. */
const silentAfter =
  (fetch: Fetch, signal: AbortSignal): Fetch =>
  (input, init) =>
    endedBy(fetch, signal)(input, init).catch((error: unknown) => {
      if (signal.aborted) return new Promise<Response>(() => undefined);
      throw error;
    });

export function untilEnded({ site, files }: Catalog, signal: AbortSignal): Catalog {
  const { origin, token, fetch = globalThis.fetch } = files;
  const core = createRemoteCaller({ origin, token, fetch: silentAfter(fetch, signal) });
  return { site, core, files: { ...files, fetch: endedBy(fetch, signal), signal } };
}
