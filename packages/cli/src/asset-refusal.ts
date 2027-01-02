// What an `asset` command prints when the server refuses or cannot be reached: the server's code and message, then the
// step that gets past it, where this command knows one.
import { isOlderEngineAnswer, FilesApiMissing } from './files/ensure-blobs.js';
import { NO_ROOM } from './files/file-end.js';
import { type FilesClient, FilesApiError } from './files/files-http.js';
import { FILES_GRANT } from './project-files.js';
import { targetFlagsOf } from './media/restore-command.js';
import { RefusedFormat, olderThanFormat, withoutApiAdvice } from './media/refused-format.js';
import { ANSWER_UNAVAILABLE, Unanswered, codeOf } from './media/requests.js';
import { type CoreError, CoreFailure } from './remote/core-failure.js';
import { type Refused, isAboutSetting, settingHint } from './setting-hint.js';
import { COMMAND } from './settings.js';

const C = COMMAND;

const olderServer = (origin: string): string =>
  `${origin} has no files API: its Foliwake engine is older than this command. Update the server.`;

/** SITE_NOT_ADOPTED on a site that never had a live release: its store is set up with the first one. */
const noFirstRelease = (site: string): string =>
  `Site ${site} has no code release yet, and the first one sets up its store. \`${C} code prepare --site ${site}\` ` +
  `makes it when the server has the site's code. A site that was created without code has none there: create a site ` +
  `from its project folder with \`${C} site create <id>\`, which sends the last commit as the first release.`;

const otherBinding = (site: string): string =>
  `The store of site ${site} must be bound to the site first: \`${C} site adopt --site ${site}\`, by an admin.`;

const unknownBinding = (site: string): string =>
  `\`${C} site status --site ${site}\` says whether the site has a live release; its store is set up by the first one.`;

/** Whether the site has a live release; null when the server does not say. */
async function hasLiveRelease(client: FilesClient): Promise<boolean | null> {
  const { remoteCallerFor } = await import('./remote/session.js');
  try {
    const { live } = await remoteCallerFor(client.origin).sites.status({ site: client.site });
    return live !== null;
  } catch {
    return null;
  }
}

/** The code has two causes, and the server's message names neither: the site's status tells them apart. */
async function notAdopted(client: FilesClient): Promise<string> {
  const hasLive = await hasLiveRelease(client);
  if (hasLive === null) return unknownBinding(client.site);
  return hasLive ? otherBinding(client.site) : noFirstRelease(client.site);
}

const CHANGED = 'The file changed while it was sent. Run the command again when nothing writes to it.';

const NOT_VERIFIED = `\`${C} asset push\` has the server check it and waits; the file is not needed here.`;

const SERVER_DISK_FULL =
  "The disk of the server itself is full, not this computer's and not the storage of the site. Its operator makes " +
  'room, or run the command again when other uploads are done: what the server has of the file is not sent again.';

/**
 * The step that gets past a refusal, by its code; null when the server's own message says all there is. `deferred`: a
 * refusal that a setting ends is put there instead, for one advice after the last file (refusalHints).
 */
async function refusalHint(client: FilesClient, refused: Refused, deferred?: Refused[]): Promise<string | null> {
  const { code } = refused;
  if (code === 'SITE_NOT_ADOPTED') return notAdopted(client);
  if (isAboutSetting(refused)) {
    if (deferred === undefined) return settingHint(client, [refused]);
    deferred.push(refused);
  }
  if (code === 'UPLOAD_HASH_MISMATCH') return CHANGED;
  if (code === 'FILE_NOT_VERIFIED') return NOT_VERIFIED;
  if (code === NO_ROOM) return SERVER_DISK_FULL;
  return null;
}

/** The steps for the refusals of several files, each once; all that settings end have one together. */
export async function refusalHints(client: FilesClient, refused: readonly Refused[]): Promise<string[]> {
  const settings: Refused[] = [];
  const hints = new Set<string>();
  for (const each of refused) {
    const hint = await refusalHint(client, each, settings);
    if (hint !== null) hints.add(hint);
  }
  return [...hints, ...(settings.length === 0 ? [] : [await settingHint(client, settings)])];
}

/** What a failure is about. */
interface About {
  /** The file the command worked on, where it is known. */
  file?: string | undefined;
  /** Where refusals go that a setting ends, of a command that works on several files. */
  deferred?: Refused[] | undefined;
}

async function hintOf(client: FilesClient, error: FilesApiError, { file, deferred }: About): Promise<string | null> {
  if (error.status === 401) return `Sign in with \`${C} login ${client.origin}\`.`;
  if (error.status === 403) return FILES_GRANT;
  return refusalHint(client, { code: error.code, file }, deferred);
}

/** A request that got no answer, as Node's fetch throws it. */
function unreachable(client: FilesClient, error: TypeError): string {
  const { code } = (error.cause ?? {}) as { code?: unknown };
  const why = typeof code === 'string' ? ` (${code})` : '';
  return (
    `${client.origin} cannot be reached, or the connection broke${why}. Run the command again: what the server has ` +
    'is not sent again.'
  );
}

const isFetchFailure = (error: unknown): error is TypeError =>
  error instanceof TypeError && (error.message === 'fetch failed' || error.message === 'terminated');

const olderCatalog = (origin: string): string =>
  `${origin} has no media catalog: its Foliwake engine is older than this command. Update the server.`;

/** What core refused of the media catalog. */
async function catalogLines(client: FilesClient, error: CoreError, about: About): Promise<string[]> {
  if (error.code === 'PROCEDURE_UNKNOWN') return [olderCatalog(client.origin)];
  const where = about.file === undefined ? '' : `${about.file}: `;
  const fields = (error.fields ?? []).map((field) => `${field.path}: ${field.message}`);
  const hint = await catalogHint(client, error, about);
  return [`${where}${error.code}: ${error.message}`, ...fields, ...(hint === null ? [] : [hint])];
}

function catalogHint(
  client: FilesClient,
  { code, category }: CoreError,
  { file, deferred }: About,
): Promise<string | null> | string | null {
  if (category === 'unauthorized') return `Sign in with \`${C} login ${client.origin}\`.`;
  if (code === 'MEDIA_DUPLICATE')
    return 'Use the item that has it, or add --allow-duplicate to make a second one on purpose.';
  if (code === 'MEDIA_ITEM_IN_USE') {
    const usage = `\`${C} asset usage <name> ${targetFlagsOf(client)}\``;
    return `${usage} counts all pages that show it, and names up to 200 of them.`;
  }
  if (code === 'CATALOG_ITEM_TRASHED') {
    return `\`${C} asset restore <name> ${targetFlagsOf(client)}\` takes it out of the trash.`;
  }
  return refusalHint(client, { code, file }, deferred);
}

/** A change without its answer: what is known of it, and how to learn the rest before anything is done again. */
async function unansweredLines(client: FilesClient, error: Unanswered, file: string | undefined): Promise<string[]> {
  const { origin, site } = client;
  const { outcome, request, cause } = error;
  const where = file === undefined ? '' : `${file}: `;
  const saved = `${where}The change is saved (request ${request}), but the server could not say what it left.`;
  const reason = codeOf(cause) === ANSWER_UNAVAILABLE ? [] : await failureLines(client, cause);
  if (outcome === 'saved') return [saved, ...reason, 'Do not run the command again for it.'];
  return [
    ...(await failureLines(client, cause, file)),
    `The change may have been saved all the same (request ${request}). Ask what became of it first:`,
    `\`${C} asset request ${request} --site ${site} --server ${origin}\``,
    'Run the command again only when it is not saved: a second run is a new request.',
  ];
}

/** A file refused as one of its format, and how to keep it as a download. */
async function refusedFormatLines(client: FilesClient, error: RefusedFormat, about: About) {
  const { file, deferred } = about;
  const older = olderThanFormat(client.origin, error.format, codeOf(error));
  if (older !== null) return [file === undefined ? older : `${file}: ${older}`, error.advice];
  return [...(await failureLines(client, error.cause, file, deferred)).map(withoutApiAdvice), error.advice];
}

/**
 * The lines for a failed `asset` command; `file`: the one it worked on, where it is known. `deferred` collects what one
 * advice for all files is to say.
 */
export async function failureLines(
  client: FilesClient | null,
  error: unknown,
  file?: string,
  deferred?: Refused[],
): Promise<string[]> {
  if (client === null) return [failureOf(error, file)];
  if (error instanceof Unanswered) return unansweredLines(client, error, file);
  if (error instanceof RefusedFormat) return refusedFormatLines(client, error, { file, deferred });
  if (error instanceof FilesApiMissing || isOlderEngineAnswer(error)) return [olderServer(client.origin)];
  if (error instanceof CoreFailure) return catalogLines(client, error.coreError, { file, deferred });
  if (isFetchFailure(error)) return [unreachable(client, error)];
  if (!(error instanceof FilesApiError)) return [failureOf(error, file)];
  const where = file === undefined ? '' : `${file}: `;
  const hint = await hintOf(client, error, { file, deferred });
  if (hint === null) return [`${where}${error.message}`];
  // The server's message for this code speaks of another site's store, which is not what happened to most people.
  if (error.code === 'SITE_NOT_ADOPTED') return [`${where}${error.code}: ${hint}`];
  return [`${where}${error.message}`, hint];
}

/** What failed on this computer; the file is named once. */
function failureOf(error: unknown, file: string | undefined): string {
  const message = error instanceof Error ? error.message : String(error);
  return file === undefined || message.includes(file) ? message : `${file}: ${message}`;
}
