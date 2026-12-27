// The command line that takes a picture out of the trash, for the places that tell a person to run it: with the site and
// the server that were asked, so that it means the same picture wherever it is run.
import { shellWord } from '../lib/shell-word.js';
import { COMMAND } from '../settings.js';

export interface CommandTarget {
  origin: string;
  site: string;
}

/** `--site … --server …`, as every command names them. */
export const targetFlagsOf = ({ origin, site }: CommandTarget): string =>
  `--site ${shellWord(site)} --server ${shellWord(origin)}`;

/** `name`: a name of the item; `~<id>` is quoted, which a shell would else read as a folder. */
export const restoreCommand = (name: string, target: CommandTarget): string =>
  `${COMMAND} asset restore ${shellWord(name)} ${targetFlagsOf(target)}`;
