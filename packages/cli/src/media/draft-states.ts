// What each draft picture is beside the media catalog of the site, compared by SHA-256 and extension: the rules of
// `foliwake dev` (the engine's src/catalog/local/draft-state.ts, foliwake/foliwake). Nothing is decoded here.
import type { HeldFile } from '../files/held-file.js';
import { refusalOf } from '../files/local-check.js';
import type { DraftsFolder } from '../local-runtime.js';
import { type NamedTarget, addCommand } from './add-command.js';
import { type CatalogAnswer, type CatalogEntry, type VersionFile, type Whom, askCatalog } from './ask-versions.js';
import { type DraftFile, linkProblem } from './draft-files.js';
import { DraftUnreachable, type Obstacle, holdDraft } from './draft-path.js';
import { aNounOf } from './item-kinds.js';
import { pictureFormatOf } from './names.js';
import { restoreCommand } from './restore-command.js';

const UNPRINTED = 'send it with `asset add`: its path has characters that cannot be printed in a command';

export type DraftState = 'new' | 'different' | 'matches' | 'not-verified' | 'invalid';

export interface JudgedDraft {
  /** The name in the catalog; null when the file's own name gives none. */
  name: string | null;
  file: string;
  state: DraftState;
  /** The state in words, for the author. */
  says: string;
  /** `matches`: the number of the version with the same picture. */
  version?: number;
  /** The command that sends the picture; null when there is nothing to send, or it cannot be printed. */
  command: string | null;
}

type Verdict = Pick<JudgedDraft, 'state' | 'says' | 'version'>;
/** What a file is to the catalog. */
export type PictureBytes = Omit<VersionFile, 'n'> & { bytes: number };

export const isInCatalog = ({ state }: JudgedDraft): boolean => state === 'matches';

/** Whether the catalog told that the picture is none it has. */
export const isToSend = ({ state }: JudgedDraft): boolean => state === 'new' || state === 'different';

const invalid = (says: string): Verdict => ({ state: 'invalid', says });
const megabytes = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

function besideItem(picture: PictureBytes, { current, versions, isWhole }: CatalogEntry): Verdict {
  const isSame = ({ sha256, ext }: VersionFile) => sha256 === picture.sha256 && ext === picture.ext;
  // First: a version that was restored is the current one and an earlier one.
  if (isSame(current)) return { state: 'matches', says: 'the current version', version: current.n };
  const earlier = versions.findLast(isSame);
  if (earlier !== undefined) {
    const says = `an earlier version; the current one is ${current.n}. To go back, restore it in the media catalog`;
    return { state: 'matches', says, version: earlier.n };
  }
  if (isWhole) return { state: 'different', says: `the current version is ${current.n}` };
  return { state: 'not-verified', says: `not version ${current.n}; the server does not tell all earlier versions` };
}

function verdictOn(name: string, picture: PictureBytes, answer: CatalogAnswer): Verdict {
  if (answer.kind === 'untold') return { state: 'not-verified', says: 'the media catalog gave no answer' };
  const item = answer.items.get(name) ?? null;
  if (item?.isTrashed) {
    const restore = `\`${restoreCommand(name, answer.asked)}\``;
    return invalid(`this is the name of a picture in the trash: take it out with ${restore}, or rename the file`);
  }
  if (item !== null && item.path !== name) {
    return invalid(`this is a former name of ${item.path}: rename the file and the reference`);
  }
  if (item !== null && item.kind !== 'image') {
    return invalid(`the media catalog has ${aNounOf(item.kind)} of this name: rename the file and the reference`);
  }
  const verdict: Verdict =
    item === null ? { state: 'new', says: 'the media catalog has no such name' } : besideItem(picture, item);
  if (verdict.state === 'matches' || picture.bytes <= answer.maxBytes) return verdict;
  const most = megabytes(answer.maxBytes);
  return invalid(`it has ${megabytes(picture.bytes)}, the site takes pictures of at most ${most}`);
}

/** The largest original of a picture (the engine's src/files/upload/originals.ts). */
const ORIGINAL_MAX_BYTES = 64 * 1024 * 1024;

const TOO_LARGE = `it is too large: a picture has at most ${megabytes(ORIGINAL_MAX_BYTES)}`;

const OBSTACLES: Readonly<Record<Exclude<Obstacle, 'link'>, string>> = {
  gone: 'it is gone',
  'no-file': 'it is not a regular file',
  changed: 'it changed while it was read: run the command again',
};

/** Why a draft could not be read, in words; any other failure is thrown. */
function obstacleOf(error: unknown): string {
  if (error instanceof DraftUnreachable) return error.why === 'link' ? linkProblem(error.at) : OBSTACLES[error.why];
  const { code } = error as NodeJS.ErrnoException;
  if (code === undefined) throw error;
  return `it cannot be read (${code})`;
}

/** The picture in a file, with the file as it was then for its upload, or why there is none. */
export async function openDraft(
  drafts: DraftsFolder,
  { file, problem }: DraftFile,
): Promise<{ picture: PictureBytes; held: HeldFile } | string> {
  if (problem !== null) return problem;
  try {
    const held = await holdDraft(drafts, file);
    if (held.size > ORIGINAL_MAX_BYTES) return TOO_LARGE;
    if (held.size === 0) return 'it is empty';
    const ext = pictureFormatOf(file)!;
    const refusal = await refusalOf({ held, ext });
    if (refusal !== null) return refusal.detail.replace(/\.$/, '');
    const { sha256, size } = await held.digest();
    return { picture: { sha256, ext, bytes: size }, held };
  } catch (error) {
    return obstacleOf(error);
  }
}

/** The same without the file, for a look at many. */
export async function readDraft(drafts: DraftsFolder, draft: DraftFile): Promise<PictureBytes | string> {
  const opened = await openDraft(drafts, draft);
  return typeof opened === 'string' ? opened : opened.picture;
}

/** The failure of an upload of a draft: when it is the file's, in the words of the listing. */
export const failureOfDraft = (file: string, error: unknown): unknown =>
  error instanceof DraftUnreachable ? new Error(`${file}: ${obstacleOf(error)}.`) : error;

export interface DraftsReport {
  drafts: JudgedDraft[];
  /** By file, what was read of each draft that is a picture. */
  pictures: ReadonlyMap<string, PictureBytes>;
  /** Null when nothing had to be asked. */
  answer: CatalogAnswer | null;
}

/** Judges `found` of a drafts folder, with one question for all; `named`: what the command to send one has to name. */
export async function judgeDrafts(
  folder: DraftsFolder,
  found: readonly DraftFile[],
  { whom, fetch, named }: { whom: Whom; fetch?: typeof globalThis.fetch; named?: NamedTarget },
): Promise<DraftsReport> {
  const pictures = new Map<DraftFile, PictureBytes | string>();
  for (const draft of found) pictures.set(draft, await readDraft(folder, draft));
  const names = found.filter((draft) => typeof pictures.get(draft) !== 'string').map(({ name }) => name!);
  const answer = names.length === 0 ? null : await askCatalog(whom, names, fetch);
  const drafts = found.map((draft): JudgedDraft => {
    const { name, file } = draft;
    const picture = pictures.get(draft)!;
    if (typeof picture === 'string') return { name, file, ...invalid(picture), command: null };
    const verdict = verdictOn(name!, picture, answer!);
    const maySend = !['matches', 'invalid'].includes(verdict.state);
    const command = maySend ? addCommand(file, name!, named) : null;
    const says = maySend && command === null ? `${verdict.says}; ${UNPRINTED}` : verdict.says;
    return { name, file, ...verdict, says, command };
  });
  const read = [...pictures].flatMap(([{ file }, picture]) =>
    typeof picture === 'string' ? [] : [[file, picture] as const],
  );
  return { drafts, pictures: new Map(read), answer };
}
