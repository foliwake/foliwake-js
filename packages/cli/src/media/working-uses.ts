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
import { setting } from '../settings.js';

/** Why no working file was read. */
export type NotRead = 'no-engine' | 'older-engine' | 'no-project' | 'other-site' | 'no-link' | 'failed';

export interface Unlooked {
  state: 'unread';
  reason: NotRead;
  why: string;
}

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
  | Unlooked;

/** All names in the working files, or why there are none to look through. */
export type WorkingNames = { state: 'read'; found: NamedPictures } | Unlooked;

/** The site a command asks; null: nobody could say which. */
export interface AskedSite {
  origin: string;
  site: string;
}

const NO_PROJECT = 'this folder is no project with a configuration';
const NO_ENGINE = 'only the Foliwake engine reads them, and it does not run this command';

const unread = (reason: NotRead, why: string): Unlooked => ({ state: 'unread', reason, why });

/**
 * What the engine on this computer finds in the working files, or why it does not look; `question`: undefined for an
 * engine that does not know the question.
 */
export async function askEngine<T>(
  question: (runtime: LocalRuntime) => Promise<T> | undefined,
): Promise<{ state: 'read'; found: T } | Unlooked> {
  const runtime = localRuntime();
  if (runtime === null) return unread('no-engine', NO_ENGINE);
  try {
    const answer = question(runtime);
    if (answer === undefined) {
      return unread('older-engine', 'the Foliwake engine on this computer is older than this command');
    }
    return { state: 'read', found: await answer };
  } catch (error) {
    const { code, message } = (await runtime.failure(error)).coreError;
    if (code === 'CONFIG_REQUIRED') return unread('no-project', NO_PROJECT);
    return unread('failed', message);
  }
}

type ProjectChoice = Pick<NamedPicturesOptions, 'config' | 'content'>;

/** Why the project whose code is in `codeRoot` is not known to be of the asked site; null: it is linked to it. */
function whyNotOf(asked: AskedSite, codeRoot: string): Unlooked | null {
  const link = readConnection(codeRoot);
  if (link === null) return unread('no-link', 'their project is not linked to a site, so they may be of another one');
  const origin = nameOrigin(link.server);
  if (origin === null) return unread('no-link', 'the link of their project names no valid server address');
  if (origin === asked.origin && link.site === asked.site) return null;
  return unread('other-site', `their project is linked to another site, ${link.site} on ${origin}`);
}

/**
 * Whether the project that the engine reads is of the asked site, by the link of its code, as the engine itself judges
 * it; null: it is. The folder the command runs in may be of another project.
 */
async function whyNotCounted(asked: AskedSite, config: string | undefined): Promise<Unlooked | null> {
  const project = await askEngine((runtime) => runtime.projectDrafts?.({ config, site: asked.site }));
  if (project.state === 'unread') return project;
  if (project.found === null) return unread('no-project', NO_PROJECT);
  return whyNotOf(asked, project.found.codeRoot);
}

/**
 * Reads the names; `config` and `content`: the flags of the command. They count only when their project is linked to
 * the asked site. Both questions name the same configuration, so that they are about the same project.
 */
export async function workingNames(asked: AskedSite | null, flags: ProjectChoice): Promise<WorkingNames> {
  const { content } = flags;
  const config = flags.config ?? setting('CONFIG');
  const refusal = asked === null ? null : await whyNotCounted(asked, config);
  if (refusal !== null) return refusal;
  return askEngine((runtime) => runtime.namedPictures?.({ config, content, site: asked?.site }));
}

/** The places that use one of `names`. */
export function workingUses(working: WorkingNames, names: readonly string[]): WorkingUses {
  if (working.state === 'unread') return working;
  const { pages, named, unread: missed, elsewhere } = working.found;
  const own = named.filter(({ name }) => names.includes(name));
  const uses = own.map(({ name, ...place }) => ({ ...place, as: name }));
  return { state: 'read', looked: pages, uses, unread: missed, elsewhere };
}
