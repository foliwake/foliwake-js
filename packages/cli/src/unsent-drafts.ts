// The stop of `foliwake preview` and `foliwake publish` before pages that name a draft picture the media catalog does
// not have as it is here (media/draft-states.ts): the site would show the picture it had before, and nobody would be
// told. Drafts exist on the author's computer only, so a publication from anywhere else cannot be stopped so.
import type { CoreCaller } from '@foliwake/core-contract';

import { ConnectRefused } from './connect-choices.js';
import { isNamedBy, listDrafts } from './media/draft-files.js';
import { type DraftsReport, isInCatalog, judgeDrafts } from './media/draft-states.js';
import { draftLines } from './render/drafts.js';

export const IGNORE_DRAFTS = 'ignore-drafts';
export const IGNORE_DRAFTS_TEXT = 'go on when the pages name draft pictures that are not in the media catalog as here';

const NAME = /asset:([a-z0-9][a-z0-9_/-]*)/g;
const ESCAPED = /\\([!-/:-@[-`{-~])/g;

/**
 * The names that follow `asset:` anywhere in the text of a page, also in a code example. This package has no Markdown
 * parser, and a name too many stops a command that a flag continues, while a missed one publishes the old picture.
 * Read once as written and once without backslash escapes (`left\_arm`).
 */
export function assetNamesIn(text: string): string[] {
  const texts = [text, text.replace(ESCAPED, '$1')];
  return texts.flatMap((each) => [...each.matchAll(NAME)].map((match) => match[1]!.replace(/\/+$/, '')));
}

export interface PagesToSend {
  cwd: string;
  core: CoreCaller;
  site: string;
  /** The texts of the pages; read only when the project has drafts. */
  pages: () => Promise<string[]>;
  /** What did not happen, for the refusal: `Nothing was sent.` */
  undone: string;
}

function refusalOf({ drafts, answer }: DraftsReport, undone: string): ConnectRefused {
  const why = answer?.kind === 'untold' ? answer.error.coreError : null;
  return new ConnectRefused(
    [
      'The pages name draft pictures that the media catalog does not have, or may not have, as they are here:',
      ...drafts.flatMap(draftLines).map((line) => `  ${line}`),
      ...(why === null ? [] : [`The media catalog gave no answer: ${why.code}: ${why.message}`]),
      `${undone} Send the drafts or take them out of the folder, or go on without them: --${IGNORE_DRAFTS}.`,
    ].join('\n'),
  );
}

/** Refuses pages that name an unsent draft. Without a drafts folder nothing is read, asked or said. */
export async function refuseUnsentDrafts({ cwd, core, site, pages, undone }: PagesToSend): Promise<void> {
  const found = await listDrafts(cwd);
  if (found === null || found.length === 0) return;
  const names = new Set((await pages()).flatMap(assetNamesIn));
  const named = found.filter((draft) => isNamedBy(draft, names));
  const report = await judgeDrafts(named, { cwd, core, site });
  const drafts = report.drafts.filter((draft) => !isInCatalog(draft));
  if (drafts.length > 0) throw refusalOf({ ...report, drafts }, undone);
}
