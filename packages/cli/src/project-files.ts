// The files of content/ that `foliwake preview` pushes (file-layer slice 4d): pages, images, data files, companion
// records and pointers; data files over 256 KiB and the files pointers name are stored through the files API first
// (files/folder-push.ts). An engine without slice 4d takes pages and images only: a folder with more is refused with
// a message that names the engine it needs, never pushed without its files.
import path from 'node:path';

import { ConnectRefused, type ConnectIO } from './connect.js';
import { isPageOrImage } from './files/data-paths.js';
import { type FilesClient, FilesApiError } from './files/files-api.js';
import {
  type AssetOutcome,
  type FolderFile,
  FolderPushError,
  ASSET_THRESHOLD_BYTES,
  folderFiles,
  pushFolder,
} from './files/folder-push.js';
import { COMMAND } from './settings.js';

const C = COMMAND;
const CONTENT = 'content';
/** The raw bytes one push carries at most: their base64 stays below the engine's 700 KB (MAX_PUSH_BASE64). */
const MAX_PUSH_BYTES = 500_000;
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

async function contentFolderFiles(cwd: string): Promise<FolderFile[]> {
  const files = await folderFiles(path.join(cwd, CONTENT)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new ConnectRefused(`This folder has no ${CONTENT}/ folder of pages.`);
    throw error;
  });
  if (!files.some((file) => file.path.endsWith('.md'))) throw new ConnectRefused(`${CONTENT}/ holds no page (.md).`);
  return files;
}

function filesClientOf(target: FilesTarget): () => FilesClient {
  return () => {
    if (target.token === null)
      throw new ConnectRefused(`Not signed in to ${target.origin}. Sign in first: \`${C} login ${target.origin}\`.`);
    return { origin: target.origin, site: target.site, token: target.token, fetch: target.fetch };
  };
}

function tooLarge(): ConnectRefused {
  const limit = `${MAX_PUSH_BYTES / 1000} KB`;
  return new ConnectRefused(
    `The files ${CONTENT}/ sends inline are larger than ${limit}, more than one push takes. Data files over ` +
      `${ASSET_THRESHOLD_BYTES / 1024} KiB are uploaded on their own; pages, images and smaller files are not.`,
  );
}

/** An answer of the files API that says the server has no such API (or not the `check` operation): an older engine. */
const isOlderFilesApi = (error: FilesApiError): boolean =>
  error.status === 404 ||
  error.status === 405 ||
  error.code === 'UPLOAD_UNEXPECTED_ANSWER' ||
  error.code === 'BATCH_INVALID';

/** The refusal of a folder this server's engine cannot take: what it has, the engine it needs. */
export function olderEngine(server: string, what: string): ConnectRefused {
  return new ConnectRefused(
    `${server} cannot take ${what}: it needs ${NEEDED_ENGINE} or later. Update the server's engine, or take ` +
      `those files out of ${CONTENT}/. Nothing was sent.`,
  );
}

const FILES_GRANT =
  'Data files and pointers are stored with a sign-in whose role on the site may write files (admin, developer or ' +
  'author; not a CI key).';

/** The files API refused or failed: as a plain refusal of the preview. */
function filesApiRefusal(error: FilesApiError, server: string): ConnectRefused {
  if (isOlderFilesApi(error)) return olderEngine(server, 'data files over 256 KiB or pointers (no files API)');
  const line = `The files API refused (${error.code}): ${error.detail}`;
  if (error.status === 401 || error.status === 403) return new ConnectRefused(`${line}\n${FILES_GRANT}`);
  return new ConnectRefused(line);
}

/** Reads content/, stores its large and pointed files, and returns what the push carries. */
export async function contentPush(cwd: string, target: FilesTarget, io: ConnectIO): Promise<ContentPush> {
  const files = await contentFolderFiles(cwd);
  try {
    const pushed = await pushFolder(files, filesClientOf(target));
    if (pushed.files.reduce((total, file) => total + file.bytes.length, 0) > MAX_PUSH_BYTES) throw tooLarge();
    reportBlobs(pushed.outcomes, pushed.sent, io);
    const data = pushed.files.map((file) => ({ path: file.path, data: file.bytes.toString('base64') }));
    return { files: data, outcomes: pushed.outcomes, sent: pushed.sent };
  } catch (error) {
    if (error instanceof FolderPushError) throw new ConnectRefused(error.message);
    if (error instanceof FilesApiError) throw filesApiRefusal(error, target.origin);
    throw error;
  }
}

function reportBlobs(outcomes: readonly AssetOutcome[], sent: number, io: ConnectIO): void {
  if (outcomes.length === 0) return;
  const uploaded = outcomes.filter((outcome) => outcome.state === 'uploaded').length;
  const stored = outcomes.length - uploaded;
  io.out(
    `Large and pointed files: ${outcomes.length} (${stored} already stored, ${uploaded} uploaded, ${sent} bytes ` +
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
  return olderEngine(server, `data files or pointers from a project folder (${shown})`);
}
