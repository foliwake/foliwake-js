// One small GET for the update checks and `foliwake update`: the npm registry and a server's `GET /api/version`.
// It sends no cookie, token or user agent, only the address and an Accept header, on a connection of its own that
// is closed after the answer. Every failure (network, status, timeout, a body over the limit) answers null, and
// the request is destroyed with it: nothing is read after the answer, and the deadline holds until the end.
import http from 'node:http';
import https from 'node:https';

/** An answer bigger than this is not what was asked for. */
export const MAX_BODY_BYTES = 64 * 1024;

export interface GetOptions {
  timeoutMs: number;
  accept: string;
}

/** The body of a 200 answer to GET `url`, or null. */
export type GetText = (url: string, options: GetOptions) => Promise<string | null>;

function requestFor(url: URL) {
  if (url.protocol === 'https:') return https.request;
  if (url.protocol === 'http:') return http.request;
  return null;
}

function urlOrNull(address: string): URL | null {
  try {
    return new URL(address);
  } catch {
    return null;
  }
}

export const getText: GetText = (address, { timeoutMs, accept }) =>
  new Promise((resolve) => {
    const url = urlOrNull(address);
    const request = url && requestFor(url);
    if (!url || !request) return resolve(null);
    // No keep-alive agent: the connection ends with the answer, so that no idle socket keeps the process alive.
    const req = request(url, { method: 'GET', headers: { accept }, agent: false });
    const timer = setTimeout(() => finish(null), timeoutMs);
    let settled = false;
    function finish(body: string | null): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy();
      resolve(body);
    }
    req.on('error', () => finish(null));
    req.on('response', (response) => readBody(response, finish));
    req.end();
  });

/** A 200 body within the limit; anything else ends the request at once (`finish` destroys it). */
function readBody(response: http.IncomingMessage, finish: (body: string | null) => void): void {
  if (response.statusCode !== 200) return finish(null);
  const chunks: Buffer[] = [];
  let size = 0;
  response.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return finish(null);
    chunks.push(chunk);
  });
  response.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
  // Cut off or failed before its end; after `end` this changes nothing (finish keeps its first answer).
  response.on('close', () => finish(null));
  response.on('error', () => finish(null));
}
