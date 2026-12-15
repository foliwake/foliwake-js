// Opens an indexed file on a range server of its own, for one test.
import { openIndexedFile } from '@foliwake/client/indexed-file';

import { withServer } from './range-server.js';

/** Opens `file` on a server of its own; `cost` is what a call added to the stats. */
export function withFile(file, use, options) {
  return withServer(file, async (server) => {
    const open = await openIndexedFile(server.url, options);
    const cost = async (call) => {
      const before = open.stats;
      const result = await call();
      return { result, requests: open.stats.requests - before.requests, bytes: open.stats.bytes - before.bytes };
    };
    return use(open, { server, cost });
  });
}
