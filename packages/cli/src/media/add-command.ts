// The command line that puts one file into the media catalog, for the places that tell an author to run it.
import { isPrintable } from '../lib/plain-text.js';
import { shellWord } from '../lib/shell-word.js';
import { COMMAND } from '../settings.js';
import type { ItemTexts } from './add-item.js';

/** What a command line named; what it did not name comes from the folder it runs in again. */
export interface NamedTarget {
  server?: string | undefined;
  site?: string | undefined;
  /** The project configuration whose drafts folder has the picture. */
  config?: string | undefined;
}

const flag = (name: string, value: string | undefined): string[] =>
  value === undefined ? [] : [`--${name}`, shellWord(value)];

/** A path that would be read as a flag is written so that it is none. */
const plainPath = (file: string): string => (file.startsWith('-') ? `./${file}` : file);

/** `--site … --server … --config …`, as far as they were named. */
const targetWords = ({ site, server, config }: NamedTarget): string[] => [
  ...flag('site', site),
  ...flag('server', server),
  ...flag('config', config && plainPath(config)),
];

const pathWord = (file: string): string => shellWord(plainPath(file));

/**
 * `foliwake asset add <file> --as <name> --update …`; `texts`: also set these; `asFile`: keep it as a download. Null
 * when it could not be copied as it is: a terminal is not given every character.
 */
export function addCommand(
  file: string,
  name: string,
  target: NamedTarget = {},
  { asFile = false, ...texts }: ItemTexts & { asFile?: boolean } = {},
): string | null {
  const { title, alt, tags = [] } = texts;
  const words = [...flag('title', title), ...flag('alt', alt), ...tags.flatMap((tag) => flag('tag', tag))];
  const how = ['--as', name, ...(asFile ? ['--as-file'] : []), '--update'];
  const command = [COMMAND, 'asset add', pathWord(file), ...how, ...words, ...targetWords(target)].join(' ');
  return isPrintable(command) ? command : null;
}

/** `foliwake asset send --save <list>` or `--list <list>`, with `more` flags; null as above. */
export function sendCommand(
  step: 'save' | 'list',
  list: string,
  target: NamedTarget = {},
  more: readonly string[] = [],
): string | null {
  const command = [COMMAND, 'asset send', `--${step}`, pathWord(list), ...more, ...targetWords(target)].join(' ');
  return isPrintable(command) ? command : null;
}
