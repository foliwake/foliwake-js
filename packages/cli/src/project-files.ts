// The files of content/ that `foliwake preview` pushes (file-layer slice 4d): pages, images, data files, companion
// records and pointers; data files over 256 KiB and the files pointers name are stored through the files API first
// (files/folder-push.ts). The tables the project's collections read always go inline (files/collection-tables.ts). An
// engine without slice 4d takes pages and images only: a folder with more is refused with a message that names the
// engine it needs, never pushed without its files. Such an engine is recognised by the first `check` request (no route
// for it), or, for a folder with no blob, by its refusal of the push's data paths, which every path passed this CLI's
// own copy of the push rules first.
import path from 'node:path';

import { ConnectRefused, type ConnectIO } from './connect.js';
import { collectionInputs, tablePathsOf } from './files/collection-tables.js';
import { dataExtensions, isPageOrImage } from './files/data-paths.js';
import { type AssetOutcome, FilesApiMissing } from './files/ensure-blobs.js';
import { type FilesClient, FilesApiError } from './files/files-http.js';
import { FolderPushError, pushFolder } from './files/folder-push.js';
import { type FolderScan, FolderRootError, type SkippedPath, scanFolder, settleLater } from './files/folder-scan.js';
import { filesNotTaken, leftOutLine } from './files/site-kinds.js';
import { redirectTables } from './redirects/tables.js';
import { committedText, readCollectionTexts } from './project-file.js';
import { COMMAND } from './settings.js';
import { cliVersion } from './version.js';

const C = COMMAND;
const CONTENT = 'content';
/** What an engine needs to take data files and pointers from a project folder. */
export const NEEDED_ENGINE = 'an engine with file layer slice 4d (foliwake/foliwake#119)';

/** One file as `sources.push` takes it. */
export interface PushFile {
  path: string;
  data: string;
}

/** What the push of content/ carries, and what was stored for it first. */
export interface ContentPush {
  files: PushFile[];
  outcomes: AssetOutcome[];
  sent: number;
}

/** Where the files API is: the server's origin, the site and the sign-in key (null: none on this computer). */
export interface FilesTarget {
  origin: string;
  site: string;
  token: string | null;
  fetch?: typeof globalThis.fetch;
}

/** The files of content/, and the paths it has that a push leaves out. */
export async function contentScan(cwd: string): Promise<FolderScan> {
  return scanFolder(path.join(cwd, CONTENT), `${CONTENT}/`).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new ConnectRefused(`This folder has no ${CONTENT}/ folder of pages.`);
    if (error instanceof FolderRootError) throw new ConnectRefused(error.message);
    throw error;
  });
}

/** Refuses a folder without a page; needs no server, so it comes before any request. */
export function requirePage(scan: FolderScan): void {
  if (scan.files.some((file) => file.path.endsWith('.md'))) return;
  throw new ConnectRefused(`${CONTENT}/ holds no page (.md).`);
}

function filesClientOf(target: FilesTarget, { transfers }: ConnectIO): () => FilesClient {
  return () => {
    if (target.token === null)
      throw new ConnectRefused(`Not signed in to ${target.origin}. Sign in first: \`${C} login ${target.origin}\`.`);
    const { origin, site, token, fetch } = target;
    return { origin, site, token, fetch, ...(transfers ? { onTransfer: transfers.show } : {}) };
  };
}

/** The refusal of a folder this server's engine cannot take: what it has, the engine it needs, what happened. */
export function olderEngine(server: string, what: string, happened: string): ConnectRefused {
  return new ConnectRefused(
    `${server} cannot take ${what}: it needs ${NEEDED_ENGINE} or later. Update the server's engine, or take ` +
      `those files out of ${CONTENT}/. ${happened}`,
  );
}

export const FILES_GRANT =
  'Data files and pointers are stored with a sign-in whose role on the site may write files (admin, developer or ' +
  'author; not a CI key).';

const NOTHING_PUSHED = 'Nothing was pushed; no file was uploaded.';

/** The files API refused or failed: as a plain refusal of the preview. */
function filesApiRefusal(error: FilesApiError): ConnectRefused {
  const line = `The files API refused (${error.code}): ${error.detail}`;
  if (error.status === 401 || error.status === 403) return new ConnectRefused(`${line}\n${FILES_GRANT}`);
  return new ConnectRefused(line);
}

const didNotAnswer = ({ origin, site }: FilesTarget): string =>
  `${origin} did not answer which kinds of files site ${site} takes. Preview again. ${NOTHING_PUSHED}`;

/**
 * Asks which of the later files of the scan the site takes, and puts those among the files. The others are left out,
 * with a line for each kind. Nothing is asked when there are none.
 */
export async function settleKinds(scan: FolderScan, target: FilesTarget, io: ConnectIO): Promise<SkippedPath[]> {
  const client = target.token === null ? null : filesClientOf(target, io)();
  const leftOut = await filesNotTaken(client, scan.later).catch((error: unknown) => {
    if (error instanceof FilesApiError) throw filesApiRefusal(error);
    throw error instanceof TypeError ? new ConnectRefused(didNotAnswer(target)) : error;
  });
  for (const each of leftOut) io.err(leftOutLine(`${CONTENT}/`, target.site, each));
  const files = leftOut.flatMap((each) => each.files);
  settleLater(scan, new Set(files));
  return files.map((file) => ({ path: file, reason: 'type' }));
}

/** The tables of content/ that the code of a commit names, by what reads them. */
export interface CodeTables {
  collections: string[];
  redirects: string[];
}

/** The tables that `commit` names from the source `sourceId`. The folder's own changes to its code do not count. */
export async function codeTables(cwd: string, sourceId: string, commit: string): Promise<CodeTables> {
  const collections = tablePathsOf(collectionInputs(await readCollectionTexts(cwd, commit)), sourceId);
  const redirects = redirectTables(await committedText(cwd, commit, 'site.yaml'), sourceId);
  return { collections, redirects };
}

/**
 * The tables that collections and redirects in the sent commit read from the source `sourceId` of
 * content/: a push carries them inline, whatever their size.
 */
export async function contentTables(cwd: string, sourceId: string, commit: string): Promise<string[]> {
  const { collections, redirects } = await codeTables(cwd, sourceId, commit);
  return [...new Set([...collections, ...redirects])].sort();
}

/**
 * Stores the large and pointed files of content/, and returns what the push carries. `tables` (contentTables) always
 * go inline.
 */
export async function contentPush(
  scan: FolderScan,
  target: FilesTarget,
  io: ConnectIO,
  tables: readonly string[] = [],
): Promise<ContentPush> {
  try {
    const pushed = await pushFolder({ ...scan, tables }, filesClientOf(target, io)).finally(() =>
      io.transfers?.clear(),
    );
    io.transfers?.finish();
    reportBlobs(pushed.outcomes, pushed.sent, io);
    const data = pushed.files.map((file) => ({ path: file.path, data: file.bytes.toString('base64') }));
    return { files: data, outcomes: pushed.outcomes, sent: pushed.sent };
  } catch (error) {
    if (error instanceof FolderPushError) throw new ConnectRefused(error.message);
    if (error instanceof FilesApiMissing) {
      throw olderEngine(target.origin, 'data files over 256 KiB or pointers (it has no files API)', NOTHING_PUSHED);
    }
    if (error instanceof FilesApiError) throw filesApiRefusal(error);
    throw error;
  }
}

const skippedLine = ({ path: file, reason }: SkippedPath): string =>
  reason === 'symlink' ? `  ${file} (a symbolic link)` : `  ${file}`;

/** Every path a push leaves out, and once what it takes. */
export function skippedLines(skipped: readonly SkippedPath[]): string[] {
  if (skipped.length === 0) return [];
  const lead =
    `Not sent from ${CONTENT}/ (a preview takes pages (.md), images and data files: ${dataExtensions().join(', ')}; ` +
    'symbolic links are never followed):';
  return [lead, ...skipped.map(skippedLine)];
}

/**
 * Said when a file was left out for its type. Whether such a file is of one of these kinds cannot be known here: the
 * server names its kinds without their extensions.
 */
export function kindsNotKnownLine(kinds: readonly string[]): string {
  return (
    `This server has kinds of data files that ${C} ${cliVersion()} does not know: ${kinds.join(', ')}. ` +
    'It cannot tell whether a file above is one of them.'
  );
}

/** How many distinct blobs (SHA-256, extension, size) the outcomes name. */
const distinct = (outcomes: readonly AssetOutcome[]): number =>
  new Set(outcomes.map(({ blob }) => `${blob.sha256}.${blob.ext}.${blob.bytes}`)).size;

function reportBlobs(outcomes: readonly AssetOutcome[], sent: number, io: ConnectIO): void {
  if (outcomes.length === 0) return;
  const uploaded = distinct(outcomes.filter((outcome) => outcome.state === 'uploaded'));
  const stored = distinct(outcomes.filter((outcome) => outcome.state === 'present'));
  io.out(
    `Files sent by pointer: ${outcomes.length} (${stored} already stored, ${uploaded} uploaded, ${sent} bytes ` +
      'sent); the push carries their pointers.',
  );
}

interface InputField {
  path?: string;
}

/**
 * A push the server refused as invalid input because of a path only an engine with slice 4d takes: an older engine.
 * Null when the refusal is something else.
 */
export function olderEngineRefusal(error: unknown, files: readonly PushFile[], server: string): ConnectRefused | null {
  const coreError = (error as { coreError?: { code?: string; fields?: InputField[] } }).coreError;
  if (coreError?.code !== 'INVALID_INPUT') return null;
  const refusedPaths = (coreError.fields ?? [])
    .map((field) => /^files\.(\d+)\.path$/.exec(field.path ?? '')?.[1])
    .filter((index): index is string => index !== undefined)
    .map((index) => files[Number(index)]?.path)
    .filter((file): file is string => file !== undefined && !isPageOrImage(file));
  if (refusedPaths.length === 0) return null;
  const shown = refusedPaths.slice(0, 5).join(', ') + (refusedPaths.length > 5 ? ', …' : '');
  const happened = 'It received the push and refused it; the preview did not change.';
  return olderEngine(server, `data files or pointers from a project folder (${shown})`, happened);
}
