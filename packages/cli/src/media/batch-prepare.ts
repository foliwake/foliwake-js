// What `foliwake asset send --save` and `foliwake asset review` do before a person decides: the drafts are judged, the
// ones that can be sent are listed with what each would replace, and the list is checked. Nothing is sent or written.
import type { DraftsFolder } from '../local-runtime.js';
import type { NamedTarget } from './add-command.js';
import type { Catalog } from './add-item.js';
import type { SignIn } from './ask-versions.js';
import { type BatchContext, type CheckedEntry, checkBatch } from './batch-check.js';
import type { BatchList } from './batch-list.js';
import { type Choice, chooseDrafts, makeBatch } from './batch-make.js';
import { listDrafts } from './draft-files.js';
import { type JudgedDraft, isToSend, judgeDrafts } from './draft-states.js';

/** What a command on a batch works with. */
export interface BatchWork {
  catalog: Catalog;
  folder: DraftsFolder;
  /** What the next command has to name. */
  named: NamedTarget;
  context: BatchContext;
}

export interface PreparedBatch {
  /** Every draft of the folder, also those that are not listed. */
  drafts: JudgedDraft[];
  /** Null: no draft is new or different. */
  list: BatchList | null;
  /** What sending the list would do, in its order. */
  checked: CheckedEntry[];
}

export interface PrepareOptions {
  /** Told before the pages are looked at, which may take a while. */
  onChoice?: (choice: Choice) => void;
  /** Another look at the same drafts: a name that has no draft to send any more is passed over, not refused. */
  isAgain?: boolean;
  /** False: each picture is checked by itself, since nobody chose yet which of them are sent together. */
  isOneList?: boolean;
}

const NOTHING: Choice = { chosen: [], passedOver: [] };

function namedAgain(drafts: readonly JudgedDraft[], names: readonly string[]): string[] {
  const sendable = new Set(drafts.filter(isToSend).map(({ name }) => name));
  return names.filter((name) => sendable.has(name));
}

/** Prepares the drafts that `names` mean; without names every one that is new or different. */
export async function prepareBatch(
  { catalog, folder, named, context }: BatchWork,
  names: readonly string[],
  { onChoice, isAgain = false, isOneList = true }: PrepareOptions = {},
): Promise<PreparedBatch> {
  const { origin, site, token, fetch } = catalog.files;
  const whom = async (): Promise<SignIn> => ({ origin, site, token });
  const { drafts, pictures, answer } = await judgeDrafts(folder, listDrafts(folder), {
    whom,
    named,
    ...(fetch === undefined ? {} : { fetch }),
  });
  if (answer?.kind === 'untold') throw answer.error;
  const meant = isAgain ? namedAgain(drafts, names) : names;
  const isNoneLeft = names.length > 0 && meant.length === 0;
  const choice = isNoneLeft ? NOTHING : chooseDrafts(drafts, pictures, meant);
  onChoice?.(choice);
  if (choice.chosen.length === 0) return { drafts, list: null, checked: [] };
  const list = await makeBatch(context, choice.chosen);
  return { drafts, list, checked: await checkBatch(context, list.pictures, { isOneList }) };
}
