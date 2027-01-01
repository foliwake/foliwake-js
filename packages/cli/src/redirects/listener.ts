import { setTimeout as pause } from 'node:timers/promises';
import { refuse } from './read.js';

export const sampleLimit = 100;
function originOf(value: string) {
  const message = 'Give --url an HTTP or HTTPS origin without a path, query or credentials.';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    refuse(message);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href !== url.origin + '/')
    refuse(message);
  return url.origin;
}

/** Set the path on an already chosen origin. Never resolve a supplied address as a relative URL. */
export async function askListener(value: string, paths: string[]) {
  const origin = originOf(value);
  const answers = [];
  const deadline = AbortSignal.timeout(60_000);
  for (const path of paths.slice(0, sampleLimit)) {
    if (answers.length) await pause(200);
    const url = new URL(origin);
    url.pathname = path;
    const response = await fetch(url, {
      method: 'HEAD',
      redirect: 'manual',
      credentials: 'omit',
      signal: AbortSignal.any([deadline, AbortSignal.timeout(5000)]),
    }).catch(() => refuse('The site did not answer in time or could not be reached.'));
    answers.push({ path, status: response.status, location: response.headers.get('location') });
    if (response.status === 429 || response.status >= 500) break;
  }
  return answers;
}
