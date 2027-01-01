// The `foliwake publish` command lines that other commands and refusals print. One that is printed for some pages
// names them again: without them it would publish every page the preview changes.
import { shellWord } from './lib/shell-word.js';
import { COMMAND } from './settings.js';

/** The pages somebody chose; nothing chosen: every page the preview changes. */
export interface Selection {
  /** Files or folders under content/. */
  paths: readonly string[];
  /** Page IDs, or addresses in the preview (`--page`). */
  pages: readonly string[];
}

export const EVERY_PAGE: Selection = { paths: [], pages: [] };

export interface PublishHow {
  /** The preview that was looked at. */
  expect?: string | undefined;
  yes?: boolean;
  withCode?: boolean;
}

export function publishCommand({ paths, pages }: Selection, { expect, yes, withCode }: PublishHow = {}): string {
  return [
    COMMAND,
    'publish',
    ...paths.map(shellWord),
    ...pages.map((page) => `--page ${shellWord(page)}`),
    ...(yes ? ['--yes'] : []),
    ...(withCode ? ['--with-code'] : []),
    ...(expect === undefined ? [] : [`--expect ${expect}`]),
  ].join(' ');
}

/** What to do when only a new preview helps. `publish` then takes that one, so no reviewed release is named. */
export const previewAgain = (chosen: Selection, how: Omit<PublishHow, 'expect'> = {}): string =>
  `Run \`${COMMAND} preview\`, review it, then run \`${publishCommand(chosen, how)}\`.`;
