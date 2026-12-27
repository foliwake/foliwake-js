// The command line that puts one picture into the media catalog, for the places that tell an author to run it.
import { isPrintable } from '../lib/plain-text.js';
import { shellWord } from '../lib/shell-word.js';
import { COMMAND } from '../settings.js';
import type { PictureTexts } from './add-picture.js';

/** What a command line named; what it did not name comes from the folder it runs in again. */
export interface NamedTarget {
  server?: string | undefined;
  site?: string | undefined;
  /** The project configuration whose drafts folder has the picture. */
  config?: string | undefined;
}

const flag = (name: string, value: string | undefined): string[] =>
  value === undefined ? [] : [`--${name}`, shellWord(value)];

/**
 * `foliwake asset add <file> --as <name> --update …`; `texts`: also set these. Null when it could not be copied as it
 * is: a terminal is not given every character.
 */
export function addCommand(
  file: string,
  name: string,
  target: NamedTarget = {},
  texts: PictureTexts = {},
): string | null {
  const path = file.startsWith('-') ? `./${file}` : file; // it would be read as a flag
  const { title, alt, tags = [] } = texts;
  const words = [...flag('title', title), ...flag('alt', alt), ...tags.flatMap((tag) => flag('tag', tag))];
  const where = [...flag('site', target.site), ...flag('server', target.server), ...flag('config', target.config)];
  const command = [COMMAND, 'asset add', shellWord(path), '--as', name, '--update', ...words, ...where].join(' ');
  return isPrintable(command) ? command : null;
}
