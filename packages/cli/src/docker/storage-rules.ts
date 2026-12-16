// What the engine accepts as the S3 storage of new sites (its src/sites/provisioning.ts and storage-config.ts), checked
// before a file is written: a server with settings that it refuses does not start. The messages never repeat a value:
// an address may hold a password.
import { DockerUsageError } from './context.js';

export interface StorageAddress {
  endpoint: string;
  region: string;
  bucket: string;
}

const BUCKET_PATTERN = /^[a-z0-9.{}-]+$/;
const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

function urlOf(value: string): URL | null {
  if (/\s/.test(value)) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function endpointProblem(value: string): string | undefined {
  const url = urlOf(value);
  const isPlain =
    url !== null &&
    ['http:', 'https:'].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    url.pathname === '/' &&
    !url.search &&
    !url.hash;
  if (isPlain) return undefined;
  return 'must be an http(s) address without a user, a password or a path, such as https://s3.example.com';
}

export function regionProblem(value: string): string | undefined {
  return /^\S+$/.test(value) ? undefined : 'must be one word, such as us-east-1 (`auto` on R2)';
}

/** The name is a pattern: the engine makes one bucket for each site and replaces {site} and {org}. */
export function bucketProblem(value: string): string | undefined {
  const example = value.replaceAll('{site}', 'site').replaceAll('{org}', 'org');
  if (value.includes('{site}') && BUCKET_PATTERN.test(value) && BUCKET_NAME.test(example)) return undefined;
  return (
    'must be a bucket name of small letters, digits, dots and dashes that holds {site}, and {org} if you like, ' +
    'such as foliwake-{org}-{site}: every site has a bucket of its own'
  );
}

/** Refuses an address that the engine would refuse at its start. */
export function checkStorageAddress({ endpoint, region, bucket }: StorageAddress): void {
  const problems: Array<[string, string | undefined]> = [
    ['--storage-endpoint', endpointProblem(endpoint)],
    ['--storage-region', regionProblem(region)],
    ['--storage-bucket', bucketProblem(bucket)],
  ];
  for (const [flag, problem] of problems) {
    if (problem) throw new DockerUsageError(`${flag} ${problem}. Nothing was changed.`);
  }
}

/** An endpoint as a command may show it: an address written into the settings by hand may hold a password. */
export function shownEndpoint(endpoint: string | null): string | null {
  if (endpoint === null) return null;
  const url = urlOf(endpoint);
  if (url === null) return '(not an address)';
  if (!url.username && !url.password) return endpoint;
  return `${url.protocol}//${url.host} (with a user or a password, not shown)`;
}
