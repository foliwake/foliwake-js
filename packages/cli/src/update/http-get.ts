// One small GET for the update checks: the npm registry and a server's `GET /api/version`. It sends no cookie,
// token or user agent, only the address and an Accept header. Every failure (network, status, timeout, a body
// over the limit) answers null.
import http from 'node:http';
import https from 'node:https';

/** An answer bigger than this is not what was asked for. */
const MAX_BODY_BYTES = 64 * 1024;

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

export const getText: GetText = (address, { timeoutMs, accept }) =>
  new Promise((resolve) => {
    const url = new URL(address);
    const request = requestFor(url);
    if (!request) return resolve(null);
    const req = request(url, { method: 'GET', headers: { accept } });
    const timer = setTimeout(() => req.destroy(), timeoutMs);
    const done = (body: string | null) => {
      clearTimeout(timer);
      resolve(body);
    };
    req.on('error', () => done(null));
    req.on('response', (response) => readBody(response, done));
    req.end();
  });

function readBody(response: http.IncomingMessage, done: (body: string | null) => void): void {
  if (response.statusCode !== 200) {
    response.resume();
    return done(null);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  response.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return response.destroy();
    chunks.push(chunk);
  });
  response.on('end', () => done(Buffer.concat(chunks).toString('utf8')));
  // Cut off or failed before its end; after `end` this changes nothing (a promise keeps its first answer).
  response.on('close', () => done(null));
}
