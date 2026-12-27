// Where the working files of the project here name a picture: pages that the server does not know yet, or knows with
// other content. Only the engine reads pages (local-runtime.ts). When it is not here, or something was not read, that
// is part of the answer: no caller may take silence for "no page names it".
import {
  type LocalRuntime,
  type NamedPicture,
  type NamedPictures,
  type NamedPicturesOptions,
  localRuntime,
} from '../local-runtime.js';
import { readConnection } from '../remote/connection.js';
import { nameOrigin } from '../remote/servers.js';

/** Why no working file was read. */
export type NotRead = 'no-engine' | 'older-engine' | 'no-project' | 'other-site' | 'failed';

/** One place that names the picture; `as`: the name written there, which may be a former one. */
export type WorkingUse = Omit<NamedPicture, 'name'> & { as: string };

export type WorkingUses =
  | {
      state: 'read';
      /** How many pages were read. */
      looked: number;
      uses: WorkingUse[];
      unread: NamedPictures['unread'];
      elsewhere: NamedPictures['elsewhere'];
    }
  | { state: 'unread'; reason: NotRead; why: string };

/** All names in the working files, or why there are none to look through. */
export type WorkingNames = { state: 'read'; found: NamedPictures } | Extract<WorkingUses, { state: 'unread' }>;

/** The site a command asks; null: nobody could say which. */
export interface AskedSite {
  origin: string;
  site: string;
}

const NO_ENGINE = 'only the Foliwake engine reads them, and it does not run this command';

const unread = (reason: NotRead, why: string): WorkingNames => ({ state: 'unread', reason, why });

/** The site this folder is linked to, when the command asks another one. */
function otherLink(asked: AskedSite | null): string | null {
  const link = readConnection(process.cwd());
  if (link === null || asked === null) return null;
  const isSame = nameOrigin(link.server) === asked.origin && link.site === asked.site;
  return isSame ? null : `${link.site} on ${link.server}`;
}

async function readBy(runtime: LocalRuntime, options: NamedPicturesOptions): Promise<WorkingNames> {
  if (runtime.namedPictures === undefined) {
    return unread('older-engine', 'the Foliwake engine on this computer is older than this command');
  }
  try {
    return { state: 'read', found: await runtime.namedPictures(options) };
  } catch (error) {
    const { code, message } = (await runtime.failure(error)).coreError;
    if (code === 'CONFIG_REQUIRED') return unread('no-project', 'this folder is no project with a configuration');
    return unread('failed', message);
  }
}

/** Reads the names; `config` and `content`: the flags of the command. */
export async function workingNames(
  asked: AskedSite | null,
  { config, content }: Pick<NamedPicturesOptions, 'config' | 'content'>,
): Promise<WorkingNames> {
  const runtime = localRuntime();
  if (runtime === null) return unread('no-engine', NO_ENGINE);
  const isNamed = config !== undefined || content !== undefined;
  const other = isNamed ? null : otherLink(asked);
  if (other !== null) return unread('other-site', `this folder is linked to another site, ${other}`);
  return readBy(runtime, { config, content, site: asked?.site });
}

/** The places that use one of `names`. */
export function workingUses(working: WorkingNames, names: readonly string[]): WorkingUses {
  if (working.state === 'unread') return working;
  const { pages, named, unread: missed, elsewhere } = working.found;
  const own = named.filter(({ name }) => names.includes(name));
  const uses = own.map(({ name, ...place }) => ({ ...place, as: name }));
  return { state: 'read', looked: pages, uses, unread: missed, elsewhere };
}
