// What an `asset` command prints when the server refuses or cannot be reached: the server's code and message, then the
// step that gets past it, where this command knows one.
import { DATA_KINDS, type DataKind } from './files/data-kinds.js';
import { isOlderEngineAnswer, FilesApiMissing } from './files/ensure-blobs.js';
import { NO_ROOM } from './files/file-end.js';
import { type FilesClient, FilesApiError } from './files/files-http.js';
import { shellWord } from './lib/shell-word.js';
import { nounOf } from './media/item-kinds.js';
import { FILES_GRANT } from './project-files.js';
import { targetFlagsOf } from './media/restore-command.js';
import { RefusedFormat, olderThanKind, withoutApiAdvice } from './media/refused-format.js';
import { ANSWER_UNAVAILABLE, Unanswered, codeOf } from './media/requests.js';
import { type CoreError, CoreFailure } from './remote/core-failure.js';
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

const kindOfFile = (file: string | undefined): DataKind | undefined =>
  DATA_KINDS.find((kind) =>
    kind.formats.some((format) => [format.ext, ...format.aliases].some((ext) => file?.toLowerCase().endsWith(ext))),
  );

function filesNotEnabled(site: string, file: string | undefined): string {
  const kind = kindOfFile(file);
  const value = kind?.availability === 'allow' ? `{"allow":["${kind.id}"]}` : '{}';
  const turningOn = `An admin turns data files on for the site: \`${C} site set --site ${site} files '${value}'\`.`;
  return withEngineNote(turningOn, kind);
}

/** The kinds that the site allows; null when this sign-in may not read them, or the server keeps no settings. */
async function allowedKinds(client: FilesClient): Promise<string[] | null> {
  const { remoteCallerFor } = await import('./remote/session.js');
  try {
    const { entry } = await remoteCallerFor(client.origin).sites.get({ site: client.site });
    const { allow = [] } = (entry.files ?? {}) as { allow?: unknown };
    return Array.isArray(allow) && allow.every((id) => typeof id === 'string') ? allow : null;
  } catch {
    return null;
  }
}

/** How an admin allows the kind: the one command, which keeps the kinds that are allowed, where they are known. */
async function allowingLine(client: FilesClient, kind: DataKind | undefined): Promise<string> {
  const allowed = kind === undefined ? null : await allowedKinds(client);
  if (kind !== undefined && allowed !== null && !allowed.includes(kind.id)) {
    const value = shellWord(JSON.stringify([...allowed, kind.id]));
    return `An admin allows it with \`${C} site set ${targetFlagsOf(client)} files.allow ${value}\`.`;
  }
  const { site } = client;
  const named = kind ? `"${kind.id}"` : 'the kind';
  return (
    `An admin adds ${named} to the kinds in \`files.allow\` of the site: \`${C} site show --site ${site}\` prints ` +
    `the list, \`${C} site set --site ${site} files.allow '[…]'\` replaces it.`
  );
}

/** The advice to allow a kind, with what to do before that when no older engine can read its first item. */
function withEngineNote(advice: string, kind: DataKind | undefined): string {
  if (!kind?.isAskedOfCatalog) return advice;
  return (
    `${advice} Before that, update every Foliwake engine that writes the site: once its media catalog has the first ` +
    `${nounOf(kind.id)}, an older engine cannot read the catalog any more, and that cannot be undone for the site.`
  );
}

async function kindNotAllowed(client: FilesClient, file: string | undefined): Promise<string> {
  const kind = kindOfFile(file);
  const allowing = await allowingLine(client, kind);
  return withEngineNote(allowing, kind);
}

const CHANGED = 'The file changed while it was sent. Run the command again when nothing writes to it.';

const NOT_VERIFIED = `\`${C} asset push\` has the server check it and waits; the file is not needed here.`;

const SERVER_DISK_FULL =
  "The disk of the server itself is full, not this computer's and not the storage of the site. Its operator makes " +
  'room, or run the command again when other uploads are done: what the server has of the file is not sent again.';

/** The step that gets past a refusal, by its code; null when the server's own message says all there is. */
export async function refusalHint(client: FilesClient, code: string, file?: string): Promise<string | null> {
  if (code === 'SITE_NOT_ADOPTED') return notAdopted(client);
  if (code === 'FILES_NOT_ENABLED') return filesNotEnabled(client.site, file);
  if (code === 'FILE_KIND_NOT_ALLOWED') return kindNotAllowed(client, file);
  if (code === 'UPLOAD_HASH_MISMATCH') return CHANGED;
  if (code === 'FILE_NOT_VERIFIED') return NOT_VERIFIED;
  if (code === NO_ROOM) return SERVER_DISK_FULL;
  return null;
}

async function hintOf(client: FilesClient, error: FilesApiError, file: string | undefined): Promise<string | null> {
  if (error.status === 401) return `Sign in with \`${C} login ${client.origin}\`.`;
  if (error.status === 403) return FILES_GRANT;
  return refusalHint(client, error.code, file);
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
async function catalogLines(client: FilesClient, error: CoreError, file: string | undefined): Promise<string[]> {
  if (error.code === 'PROCEDURE_UNKNOWN') return [olderCatalog(client.origin)];
  const where = file === undefined ? '' : `${file}: `;
  const fields = (error.fields ?? []).map((field) => `${field.path}: ${field.message}`);
  const hint = await catalogHint(client, error, file);
  return [`${where}${error.code}: ${error.message}`, ...fields, ...(hint === null ? [] : [hint])];
}

function catalogHint(
  client: FilesClient,
  { code, category }: CoreError,
  file: string | undefined,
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
  return refusalHint(client, code, file);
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
async function refusedFormatLines(client: FilesClient, error: RefusedFormat, file: string | undefined) {
  const older = olderThanKind(client.origin, error.format, codeOf(error));
  if (older !== null) return [file === undefined ? older : `${file}: ${older}`, error.advice];
  return [...(await failureLines(client, error.cause, file)).map(withoutApiAdvice), error.advice];
}

/** The lines for a failed `asset` command; `file`: the one it worked on, where it is known. */
export async function failureLines(client: FilesClient | null, error: unknown, file?: string): Promise<string[]> {
  if (client === null) return [failureOf(error, file)];
  if (error instanceof Unanswered) return unansweredLines(client, error, file);
  if (error instanceof RefusedFormat) return refusedFormatLines(client, error, file);
  if (error instanceof FilesApiMissing || isOlderEngineAnswer(error)) return [olderServer(client.origin)];
  if (error instanceof CoreFailure) return catalogLines(client, error.coreError, file);
  if (isFetchFailure(error)) return [unreachable(client, error)];
  if (!(error instanceof FilesApiError)) return [failureOf(error, file)];
  const where = file === undefined ? '' : `${file}: `;
  const hint = await hintOf(client, error, file);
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
