// What `foliwake publish` decides when the preview has new site code: `foliwake preview` built it with the last
// commit's code (the preview records `prepared_for_code`), or a migration prepared it and the code waits there for its
// release (`preview_update: migration`). The release itself is publish-one-release.ts.
import type { CoreCaller, SiteStatus } from './core-types.js';
import { EVERY_PAGE, type Selection, previewAgain, publishCommand } from './publish-command.js';
import { type RedirectChanges, redirectsText } from './redirect-changes.js';
import { COMMAND } from './settings.js';

const C = COMMAND;

/** Said whenever a publication with new code stops: the two go live together or not at all. */
export const NOTHING_LIVE = 'Neither the code nor the pages went live.';

type PreviewVersion = NonNullable<SiteStatus['previewVersion']>;
/** The source snapshots a preview was built from. */
export type SourceInputs = PreviewVersion['inputs'];

/** New site code waiting in the reviewed preview, and the live release it would replace. */
export interface NewCode {
  /** The code release the preview was prepared for (cd_…). */
  code: string;
  /** The commit it was prepared from: this folder's last preview knows it, or the preview records it. */
  commit: string | null;
  /** A migration prepared the preview: its pages may also go live alone, on the live code. */
  waiting: boolean;
  /** The live release and its code, as read before asking. */
  live: { siteRelease: string; code: string };
  /** The source snapshots the reviewed preview was built from. */
  inputs: SourceInputs;
  /** The pages it built from them (null: not recorded); the others show an earlier source or live. */
  built: string[] | null;
}

/** The new code of the reviewed preview `reviewed`, or null when publishing it needs no code release. */
export function newCodeOf(status: SiteStatus, reviewed: string, commit: string | null): NewCode | null {
  const version = status.previewVersion;
  if (!version || version.site_release !== reviewed) return null;
  const waiting = version.preview_update === 'migration';
  const code = waiting ? version.code_release : version.prepared_for_code;
  if (!code || !status.live || code === status.live.code_release) return null;
  return {
    code,
    commit: commit ?? version.source_revision?.replace(/^git:/, '') ?? null,
    waiting,
    live: { siteRelease: status.live.site_release, code: status.live.code_release },
    inputs: version.inputs,
    built: version.pages,
  };
}

/** 1 page, 2 pages. */
export const pageCount = (count: number): string => `${count} page${count === 1 ? '' : 's'}`;

/**
 * What `publish` does about new code: ask in the terminal, release it without asking, publish the pages alone on the
 * live code, or refuse.
 */
export type CodeChoice = 'ask' | 'release' | 'pages' | { refused: string };

export function codeChoice(
  newCode: NewCode,
  { yes, withCode, terminal }: { yes: boolean; withCode: boolean; terminal: boolean },
): CodeChoice {
  if (newCode.waiting && !withCode) return 'pages';
  if (yes && withCode) return 'release';
  if (yes) return { refused: yesWithoutCode(newCode) };
  if (terminal) return 'ask';
  return {
    refused:
      `Not a terminal: pass --yes --with-code to release the new site code ${newCode.code} together with the ` +
      'pages without being asked. Nothing was published.',
  };
}

function yesWithoutCode(newCode: NewCode): string {
  return (
    `This preview has new site code ${newCode.code}; --yes alone never releases code. ` +
    `Pass --yes --with-code to release it together with the pages. Nothing was published.`
  );
}

/** The server has the last word: it may keep the redirects of live, and says so then. */
const redirectsGoLive = (redirects: RedirectChanges): string =>
  `Redirects of the site go live with it when the server accepts them then: ${redirectsText(redirects)}.`;

/** The second question, when only the preview prepared for the release shows these redirects. */
export const redirectsQuestion = (redirects: RedirectChanges): string =>
  `The reviewed preview did not show these redirects. ${redirectsGoLive(redirects)} Release all the same?`;

/** The one question of `publish` when the preview has new code. */
export function codeQuestion(pages: number, redirects: RedirectChanges | null = null): string {
  const what =
    pages === 0 ? 'Release it (it changes no page content)?' : `Release it together with ${pageCount(pages)}?`;
  const more = redirects === null ? '' : ` ${redirectsGoLive(redirects)}`;
  const effect = `It changes every page of the live site.${more}`;
  return `The preview has new site code (styles, scripts, blocks). ${what} ${effect}`;
}

/** The line under the page list that names the code. */
export function codeLine(newCode: NewCode): string {
  const commit = newCode.commit ? ` (commit ${newCode.commit.slice(0, 7)})` : '';
  return `  code     ${newCode.code}${commit}: new site code; live runs ${newCode.live.code}`;
}

/** How many pages a line names. */
const NAMED_MAX = 10;

/** `a, b and 3 more`. */
export function namedPages(pages: readonly string[]): string {
  const more = pages.length > NAMED_MAX ? ` and ${pages.length - NAMED_MAX} more` : '';
  return `${pages.slice(0, NAMED_MAX).join(', ')}${more}`;
}

/** Said before the question, of the pages that cannot be compared again before they go live. */
export const notToldLine = (pages: readonly string[]): string =>
  `The server does not tell which pictures and files of Media these pages have in the preview: ${namedPages(pages)}. ` +
  'The release takes the versions that are current when it is made, which may be others than you looked at.';

/** Said before the question whenever new code goes live: no answer of the server tells these texts. */
export const TEXTS_NOT_COMPARED =
  'Not compared with what you looked at: the texts that Media gives pictures, such as alt texts. The release takes ' +
  'those that are current when it is made.';

/** Said when only the pages of a preview with waiting code go live. */
export const waitingLine = (newCode: NewCode, chosen: Selection, expect: string): string =>
  `New site code ${newCode.code} waits in this preview and stays off live: ` +
  `\`${publishCommand(chosen, { withCode: true, expect })}\` releases it together with the pages.`;

const roleRefusal = (command: string): string =>
  'Your role may not release code to live: that needs an admin, or a developer allowed to change live. ' +
  `${NOTHING_LIVE} They can review this preview and run \`${command}\`.`;

/**
 * Why this caller may not release code with pages, before asking (null: allowed, or not known: the server decides).
 * `command`: what somebody who may runs instead.
 */
export async function codeRoleRefusal(core: CoreCaller, site: string, command: string): Promise<string | null> {
  const access = await core.sites.access({ site }).catch(() => null);
  if (!access) return null;
  const needed = ['code.prepare', 'code.release', 'publish.live'];
  return needed.some((action) => access.actions[action] === false) ? roleRefusal(command) : null;
}

/** The commands that do it by hand, printed when the author answers no. */
export function byHandLines(newCode: NewCode, newPages: readonly string[]): string[] {
  const add = newPages.length > 0 ? ` --add ${newPages.join(',')}` : '';
  return [
    'To do it by hand:',
    `  ${C} migration prepare ${newCode.code}${add}   # every page on the new code, in preview; live stays as it is`,
    '  then review the preview and run the `migration commit` command it prints',
  ];
}

/** What a refused publication tells the author to do next, from the refusal's code and message. */
export function refusalAdvice(
  error: { code: string; message: string } | null | undefined,
  chosen: Selection = EVERY_PAGE,
  expect?: string,
): string | null {
  if (!error) return null;
  const preparedFor = /prepared for code (cd_[0-9a-f]+)/.exec(error.message)?.[1];
  if (error.code === 'PUBLISH_PREVIEW_CHANGED' && preparedFor)
    return (
      `The preview has new site code ${preparedFor} that is not live: ` +
      `run \`${publishCommand(chosen, { expect })}\` in a terminal to release it together with the pages, or ` +
      `\`${publishCommand(chosen, { yes: true, withCode: true, expect })}\`.`
    );
  if (error.code === 'PUBLISH_CODE_CHANGED') return `Live code changed since this preview. ${previewAgain(chosen)}`;
  if (error.code === 'PUBLISH_PREVIEW_CHANGED')
    return `The preview changed since it was reviewed. ${previewAgain(chosen)}`;
  return null;
}
