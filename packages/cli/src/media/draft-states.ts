// What each draft picture is beside the media catalog of the site: new there, different from what it has, one of its
// versions, not verified, or no draft at all. Pictures are compared by SHA-256 and extension. The rules are those of
// `foliwake dev` in the engine (src/catalog/local/, foliwake/foliwake).
import path from 'node:path';

import type { CoreCaller } from '@foliwake/core-contract';

import { type NamedTarget, addCommand } from './add-command.js';
import { type CatalogAnswer, type CatalogEntry, type VersionFile, askCatalog } from './ask-versions.js';
import type { DraftFile } from './draft-files.js';
import { DraftProblem, type PictureBytes, megabytes, readPicture } from './draft-picture.js';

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
  /** The version the site shows now, where the catalog told it. */
  current?: number;
  /** The command that sends the picture; null when there is nothing to send. */
  command: string | null;
}

type Verdict = Pick<JudgedDraft, 'state' | 'says' | 'version' | 'current'>;

/** The drafts with their states; `answer`: null when nothing had to be asked. */
export interface DraftsReport {
  drafts: JudgedDraft[];
  answer: CatalogAnswer | null;
}

/** Whether the catalog is known to have the picture as it is here. */
export const isInCatalog = ({ state }: JudgedDraft): boolean => state === 'matches';

const isSame = (a: Omit<VersionFile, 'n'>, b: Omit<VersionFile, 'n'>): boolean =>
  a.sha256 === b.sha256 && a.ext === b.ext;

function besideItem(picture: PictureBytes, { current, versions, isWhole }: CatalogEntry): Verdict {
  // First: a version that was brought back is the current one and an earlier one.
  if (isSame(current, picture)) {
    const says = `the same picture as version ${current.n}, the current one`;
    return { state: 'matches', says, version: current.n, current: current.n };
  }
  const earlier = versions.findLast((each) => isSame(each, picture));
  if (earlier !== undefined) {
    const says =
      `the same picture as version ${earlier.n}, an earlier one; the site shows version ${current.n}. ` +
      `To show it again, restore version ${earlier.n} in the media catalog: a draft does not bring it back`;
    return { state: 'matches', says, version: earlier.n, current: current.n };
  }
  if (isWhole) {
    const says = `another picture than version ${current.n}, which the site shows, and than every earlier one`;
    return { state: 'different', says, current: current.n };
  }
  const says =
    `another picture than version ${current.n}, which the site shows; the server did not tell all earlier versions, ` +
    'so it may be one of them';
  return { state: 'not-verified', says, current: current.n };
}

const invalid = (says: string): Verdict => ({ state: 'invalid', says });

/** The state of the draft of `name`, which holds `picture`. */
function verdictOn(name: string, file: string, picture: PictureBytes, answer: CatalogAnswer): Verdict {
  const item = answer.kind === 'told' ? answer.items.get(name) : undefined;
  if (answer.kind === 'untold' || item === undefined) {
    return { state: 'not-verified', says: 'the media catalog gave no answer about it' };
  }
  if (item !== null && item.path !== name) {
    return invalid(`${name} is a former name: the picture is ${item.path} now. Rename the file and the reference`);
  }
  const verdict: Verdict =
    item === null ? { state: 'new', says: 'the media catalog has no such picture' } : besideItem(picture, item);
  if (verdict.state === 'matches' || picture.bytes <= answer.maxBytes) return verdict;
  const [has, most] = [megabytes(picture.bytes), megabytes(answer.maxBytes)];
  return invalid(`${file} is ${has}; the site takes pictures of at most ${most}. Export it at a smaller size`);
}

/** A draft whose file was read, or why it is none. */
type ReadDraft = { draft: DraftFile; picture: PictureBytes } | { draft: DraftFile; problem: string };

async function readDraft(cwd: string, draft: DraftFile): Promise<ReadDraft> {
  if (draft.problem !== null) return { draft, problem: draft.problem };
  try {
    return { draft, picture: await readPicture(path.join(cwd, draft.file), draft.file) };
  } catch (error) {
    if (error instanceof DraftProblem) return { draft, problem: error.message };
    throw error;
  }
}

/** Judges `drafts` of the project in `cwd` for one site, with one question to its catalog for all of them. */
export async function judgeDrafts(
  drafts: readonly DraftFile[],
  { cwd, core, site, named = {} }: { cwd: string; core: CoreCaller; site: string; named?: NamedTarget },
): Promise<DraftsReport> {
  const read: ReadDraft[] = [];
  for (const draft of drafts) read.push(await readDraft(cwd, draft));
  const names = read.flatMap((each) => ('picture' in each ? [each.draft.name!] : []));
  const answer = names.length === 0 ? null : await askCatalog(core, site, names);
  const judged = read.map((each): JudgedDraft => {
    const { file } = each.draft;
    const name = each.draft.name || null;
    if ('problem' in each) return { name, file, ...invalid(each.problem.replace(/\.$/, '')), command: null };
    const verdict = verdictOn(name!, file, each.picture, answer!);
    const isToSend = verdict.state !== 'invalid' && verdict.state !== 'matches';
    return { name, file, ...verdict, command: isToSend ? addCommand(file, name!, named) : null };
  });
  return { drafts: judged, answer };
}
