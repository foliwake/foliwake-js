// Whether the site takes the files of a kind that not every site and engine has. The server's list of limits names
// every kind, whatever the site allows, and only an admin may read the settings. So the files API is asked, as before an
// upload: its `check` batch refuses a file of a kind the site does not take, begins nothing and stores nothing. An
// older engine refuses it too. A folder that has such files is sent without them then, as before there was the kind.
import { createHash } from 'node:crypto';

import { nounsOf } from '../media/item-kinds.js';
import { DATA_KINDS } from './data-kinds.js';
import { laterKindOf } from './data-paths.js';
import { isWithoutVerdict } from './file-end.js';
import { type BlobId, type CheckAnswer, checkBlobs } from './files-api.js';
import { type FilesClient, FilesApiError } from './files-http.js';
import type { FolderFile } from './folder-scan.js';

/** The files of one kind that are not sent; `unasked`: why it is not known whether the site takes them. */
export interface LeftOut {
  kind: string;
  files: string[];
  unasked?: string;
}

/** The smallest file: no limit of a site stands in its way, so a refusal is about its kind. */
const PROBE = Buffer.from([0]);

function probeOf(kind: string): BlobId {
  const [format] = DATA_KINDS.find(({ id }) => id === kind)!.formats;
  return { sha256: createHash('sha256').update(PROBE).digest('hex'), bytes: PROBE.length, ext: format!.ext.slice(1) };
}

/** A refusal of the question: by an engine without it, or of a sign-in that may not ask. Other failures may pass. */
const isFinal = (error: unknown): error is FilesApiError =>
  error instanceof FilesApiError && error.status >= 400 && error.status < 500 && ![408, 429].includes(error.status);

/** A check without a verdict, which the batch tells of the file, is no answer to the question either. */
function requireAnswer(answer: CheckAnswer): void {
  if (answer.status !== 'unverified' || !isWithoutVerdict(answer.code)) return;
  throw new FilesApiError(503, answer.code!, answer.message ?? 'The server did not answer.');
}

/** The kinds among `files` that the site does not take. Throws when the server cannot answer now. */
async function kindsNotTaken(client: FilesClient | null, kinds: readonly string[]): Promise<Omit<LeftOut, 'files'>[]> {
  const unasked = (why: string) => kinds.map((kind) => ({ kind, unasked: why }));
  if (client === null) return unasked('no sign-in');
  let answers: CheckAnswer[];
  try {
    answers = await checkBlobs(client, kinds.map(probeOf));
  } catch (error) {
    if (!isFinal(error)) throw error;
    return unasked(error.code);
  }
  answers.forEach(requireAnswer);
  return kinds.filter((_, index) => answers[index]!.status === 'refused').map((kind) => ({ kind }));
}

/** What of `files`, all of later kinds, is not sent to the site. Nothing is asked when there are none. */
export async function filesNotTaken(client: FilesClient | null, files: readonly FolderFile[]): Promise<LeftOut[]> {
  const kinds = [...new Set(files.map((file) => laterKindOf(file.path)!))];
  if (kinds.length === 0) return [];
  const notTaken = await kindsNotTaken(client, kinds);
  return notTaken.map((each) => ({
    ...each,
    files: files.filter((file) => laterKindOf(file.path) === each.kind).map((file) => file.path),
  }));
}

const shown = (file: string): string => (/[\r\n]/.test(file) ? JSON.stringify(file) : file);

/** One line for each kind that is left out. */
export function leftOutLine(folder: string, site: string, { kind, files, unasked }: LeftOut): string {
  const [what, names] = [nounsOf(kind), files.map(shown).join(', ')];
  const why =
    unasked === undefined
      ? `site ${site} does not take ${what}`
      : `the server did not say whether site ${site} takes ${what} (${unasked})`;
  return `Left out of ${folder}, since ${why}: ${names}`;
}
