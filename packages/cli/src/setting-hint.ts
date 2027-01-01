// How an admin lets a site take the kinds of files that were refused: one command for all of them. A command replaces
// the list of kinds, so it repeats those that are allowed, and it names the revision they were read at: run after
// another change of the site, it is refused and takes nothing back. Without a revision there is no command, only words.
import { DATA_KINDS, type DataKind } from './files/data-kinds.js';
import type { FilesClient } from './files/files-http.js';
import { shellWord } from './lib/shell-word.js';
import { nounOf } from './media/item-kinds.js';
import { targetFlagsOf } from './media/restore-command.js';
import { COMMAND } from './settings.js';

const C = COMMAND;

/** A refusal of the server; `file`: the one it was about, whose extension says its kind. */
export interface Refused {
  code: string;
  file?: string | undefined;
}

const NOT_ENABLED = 'FILES_NOT_ENABLED';
const NOT_ALLOWED = 'FILE_KIND_NOT_ALLOWED';

/** Whether the refusal is one that a setting of the site ends. */
export const isAboutSetting = ({ code }: Refused): boolean => code === NOT_ENABLED || code === NOT_ALLOWED;

const extensionsOf = ({ formats }: DataKind): string[] => formats.flatMap(({ ext, aliases }) => [ext, ...aliases]);

const isOfKind = (kind: DataKind, file: string | undefined): boolean =>
  extensionsOf(kind).some((ext) => file?.toLowerCase().endsWith(ext));

const isWordList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((word) => typeof word === 'string');

/** One setting of the site as `foliwake site set` takes it. */
interface Setting {
  path: string;
  value: unknown;
}

const settingWords = ({ path, value }: Setting): string => `${path} ${shellWord(JSON.stringify(value))}`;

/** A site without data files takes them with `files`, and the kinds of its own choice by their names. */
const turnedOn = (kinds: readonly DataKind[]): Setting => ({
  path: 'files',
  value: kinds.length === 0 ? {} : { allow: kinds.map(({ id }) => id) },
});

/** The list of what is allowed with `more` added; null when it has them already, or is no list. */
function extended(path: string, setting: unknown, more: readonly string[]): Setting | null {
  const { allow = [] } = (setting ?? {}) as { allow?: unknown };
  if (!isWordList(allow)) return null;
  const added = more.filter((word) => !allow.includes(word));
  return added.length === 0 ? null : { path, value: [...allow, ...added] };
}

/** The setting that takes the kinds too. A site may have it under its older name `data`, which lists extensions. */
function settingFor(entry: Record<string, unknown>, kinds: readonly DataKind[]): Setting | null {
  if (entry.data !== undefined) return extended('data.allow', entry.data, kinds.flatMap(extensionsOf));
  if (entry.files === undefined) return turnedOn(kinds);
  return extended(
    'files.allow',
    entry.files,
    kinds.map(({ id }) => id),
  );
}

/** The settings of the site; null when this sign-in may not read them, or the server keeps none. */
async function settingsOf(client: FilesClient) {
  const { remoteCallerFor } = await import('./remote/session.js');
  try {
    return await remoteCallerFor(client.origin).sites.get({ site: client.site });
  } catch {
    return null;
  }
}

/**
 * The advice where the settings are not known: what to look at and what to add, in words. No command is given that
 * replaces a setting nobody has seen: it would take back what another admin set.
 */
function generalAdvice(client: FilesClient, kinds: readonly DataKind[]): string {
  const look = `An admin looks at the settings of the site first, with \`${C} site show ${targetFlagsOf(client)}\`.`;
  if (kinds.length === 0)
    return `${look} The site takes data files once it has the setting \`files\`, also an empty one.`;
  const named = kinds.map(({ id }) => `"${id}"`).join(' and ');
  return (
    `${look} The list \`files.allow\` needs ${named} beside the kinds it has. A site with the older setting \`data\` ` +
    `needs ${kinds
      .flatMap(extensionsOf)
      .map((ext) => `"${ext}"`)
      .join(', ')} in \`data.allow\` instead.`
  );
}

/** What to do before a kind is allowed whose first item no older engine can read. */
function engineNotes(kinds: readonly DataKind[]): string[] {
  return kinds
    .filter(({ isAskedOfCatalog }) => isAskedOfCatalog)
    .map(
      ({ id }) =>
        `Before that, update every Foliwake engine that writes the site: once its media catalog has the first ` +
        `${nounOf(id)}, an older engine cannot read the catalog any more, and that cannot be undone for the site.`,
    );
}

/** The one advice for all these refusals, each of which is about a setting. */
export async function settingHint(client: FilesClient, refused: readonly Refused[]): Promise<string> {
  const kinds = DATA_KINDS.filter(
    (kind) => kind.availability === 'allow' && refused.some(({ file }) => isOfKind(kind, file)),
  );
  const isKnown = refused.every(({ file }) => DATA_KINDS.some((kind) => isOfKind(kind, file)));
  const site = isKnown ? await settingsOf(client) : null;
  const setting = site === null ? null : settingFor(site.entry, kinds);
  if (site === null || setting === null) {
    return [generalAdvice(client, kinds), ...engineNotes(kinds)].join(' ');
  }
  const command = `${C} site set ${targetFlagsOf(client)} --expect ${site.revision} ${settingWords(setting)}`;
  return [`An admin allows it with \`${command}\`.`, ...engineNotes(kinds)].join(' ');
}
