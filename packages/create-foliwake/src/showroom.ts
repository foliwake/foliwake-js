// create-foliwake: the showroom, the one repository with the public demos (`demos/<name>/`, each a complete site).
// Its default branch is downloaded whole, as the tar.gz GitHub makes of it, into memory: one request gives the names
// of the demos and their files from the same commit, without Git and without a dependency. Nothing is written here.
import { gunzipSync } from 'node:zlib';

import { CreateUsageError, TEMPLATES } from './options.js';
import { type TarArchive, TarError, readTar } from './tar.js';

/** HEAD: the repository's default branch, whatever its name. */
const SHOWROOM_ARCHIVE = 'https://github.com/foliwake/foliwake-showroom/archive/HEAD.tar.gz';
/** Another address of the archive: a mirror, or a local server in tests. */
export const ARCHIVE_VARIABLE = 'FOLIWAKE_SHOWROOM_ARCHIVE';

const MIB = 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 50 * MIB;
const MAX_UNPACKED_BYTES = 200 * MIB;
/** For the request and the whole answer. What follows is bounded by the sizes here and in tar.ts, not by time. */
const DOWNLOAD_TIMEOUT_MS = 120_000;

class DownloadError extends Error {}

export const archiveAddress = (env: NodeJS.ProcessEnv): string => env[ARCHIVE_VARIABLE] || SHOWROOM_ARCHIVE;

async function bodyOf(response: Response): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAX_DOWNLOAD_BYTES) throw new DownloadError(`it is larger than ${MAX_DOWNLOAD_BYTES / MIB} MiB`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function download(address: string, timeoutMs: number): Promise<Buffer> {
  const response = await fetch(address, { signal: AbortSignal.timeout(timeoutMs) });
  if (response.ok) return bodyOf(response);
  await response.body?.cancel();
  throw new DownloadError(`the answer was ${response.status}`);
}

function unpack(packed: Buffer): Buffer {
  try {
    return gunzipSync(packed, { maxOutputLength: MAX_UNPACKED_BYTES });
  } catch (error) {
    const isTooLarge = (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE';
    const reason = isTooLarge ? `it unpacks to more than ${MAX_UNPACKED_BYTES / MIB} MiB` : 'it is no complete tar.gz';
    throw new DownloadError(reason);
  }
}

/** What went wrong, in a few words; undefined for an error that is ours, not the download's. */
function reasonOf(error: unknown, timeoutMs: number): string | undefined {
  if (error instanceof DownloadError) return error.message;
  if (error instanceof TarError) return `the archive cannot be read: ${error.message}`;
  if (!(error instanceof Error)) return undefined;
  if (error.name === 'TimeoutError') return `no complete answer within ${timeoutMs / 1000} seconds`;
  if (!(error instanceof TypeError)) return undefined; // fetch reports every network failure as a TypeError
  const { code, message } = (error.cause ?? {}) as { code?: string; message?: string };
  return code ?? message ?? error.message;
}

/** The showroom's archive; `name` is the template that was asked for. Throws CreateUsageError when it is not read. */
export async function fetchShowroom(
  name: string,
  address: string,
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
): Promise<TarArchive> {
  try {
    return readTar(unpack(await download(address, timeoutMs)));
  } catch (error) {
    const reason = reasonOf(error, timeoutMs);
    if (reason === undefined) throw error;
    throw new CreateUsageError(
      `"${name}" is not a built-in template (${TEMPLATES.join(', ')}), and the demos could not be read from ` +
        `${address}: ${reason}. Nothing was written. The built-in templates need no network.`,
    );
  }
}
