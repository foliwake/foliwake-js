// The command line that puts one picture into the media catalog, for the places that tell an author to run it.
import { shellWord } from '../lib/shell-word.js';
import { COMMAND } from '../settings.js';
import type { PictureTexts } from './add-picture.js';

/** The server and the site a command line named; what it did not name comes from the folder's link again. */
export interface NamedTarget {
  server?: string | undefined;
  site?: string | undefined;
}

// A value or a path that begins with "-" would be read as a flag.
function flag(name: string, value: string | undefined): string[] {
  if (value === undefined) return [];
  return value.startsWith('-') ? [`--${name}=${shellWord(value)}`] : [`--${name}`, shellWord(value)];
}

/** `foliwake asset add <file> --as <name> --update …`; `texts`: also set these. */
export function addCommand(file: string, name: string, target: NamedTarget = {}, texts: PictureTexts = {}): string {
  const path = file.startsWith('-') ? `./${file}` : file;
  const { title, alt, tags = [] } = texts;
  const words = [...flag('title', title), ...flag('alt', alt), ...tags.flatMap((tag) => flag('tag', tag))];
  const where = [...flag('site', target.site), ...flag('server', target.server)];
  return [COMMAND, 'asset add', shellWord(path), '--as', name, '--update', ...words, ...where].join(' ');
}
