// The command line that takes a picture out of the trash, for the places that tell a person to run it: with the site
// and the server that were asked, so that it means the same picture wherever it is run.
import { shellWord } from '../lib/shell-word.js';
import { COMMAND } from '../settings.js';
import { CLI_NAME } from '../typed-command.js';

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

/** The server writes the plain name of the command, however this one is run. */
const UNTARGETED = new RegExp(`\`${CLI_NAME} asset restore ('[^']+'|[^\\s\`']+)\``, 'g');

/** A text of the server, which does not know how it was reached: its restore commands get the site and the server. */
export const withTarget = (text: string, target: CommandTarget): string =>
  text.replace(UNTARGETED, (_whole, name: string) => `\`${COMMAND} asset restore ${name} ${targetFlagsOf(target)}\``);

/** The fields of a diagnostic, and of a problem made of one, that say what to do. */
const ADVICE: ReadonlySet<string> = new Set(['fix', 'hint']);

/** An answer of the server with the same done in what its diagnostics advise; everything else is as it was sent. */
export function adviceWithTarget(value: unknown, target: CommandTarget): unknown {
  if (Array.isArray(value)) return value.map((each) => adviceWithTarget(each, target));
  if (value === null || typeof value !== 'object') return value;
  const targeted = (name: string, field: unknown) =>
    ADVICE.has(name) && typeof field === 'string' ? withTarget(field, target) : adviceWithTarget(field, target);
  return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, targeted(name, field)]));
}
