// The last step of `foliwake create`: «Connect to a Foliwake server?». In a terminal: which server (each
// signed in to, those signed out of, another one, or not now; not asked with --server or FOLIWAKE_SERVER), the
// sign-in when it is needed (as `login`), then a new site (offered to admins), an existing one, or not now.
// Without a terminal: only --create-site or --link-site, on the server `site create` would choose. Runs the
// same code as `site create` and `site link` in the new folder.
import { CREATED_SITE_ID_MAX, createdSiteIdProblem } from '@foliwake/core-contract';
import { localSiteId, suggestSiteId } from 'create-foliwake';

import {
  ConnectRefused,
  connectChoices,
  createSite,
  inFolder,
  knownServers,
  linkSite,
  preflightSettings,
  type ConnectIO,
  type KnownServer,
} from './connect.js';
import type { LocalServer } from './docker/local-servers.js';
import { terminalQuestions } from './connect-prompts.js';
import { type PromptStreams, askConnect, askNewSiteId, askServer } from './lib/prompts.js';
import { onServer, shellWord } from './lib/shell-word.js';
import { cloudConfigured, serverOrigin } from './remote/servers.js';
import { serverOffer } from './server-offer.js';
import { COMMAND, setting } from './settings.js';
import type { QuestionStreams } from './terminal.js';

export interface ConnectStep {
  /** The project folder, as created. */
  target: string;
  /** The site id the answers named, if any. */
  siteId: string | null;
  /** The project has its first commit (a new site gets its code from it). */
  committed: boolean;
  interactive: boolean;
  createSite: boolean;
  linkSite: string | undefined;
  /** An origin, from --server. */
  server: string | undefined;
  relink: boolean;
  /** A new site's organisation and repository (`--org`, `--repository`; see connect-choices.ts). */
  org?: string | undefined;
  repository?: string | undefined;
  /** Create the site without the project settings it cannot take (`connect --skip-settings`). */
  skipSettings?: boolean | undefined;
  /** Where it asks; `interactive` was decided by these. */
  prompts: QuestionStreams;
  /** The person asked to connect (`connect`); `create` only offers it. */
  wantsServer?: boolean;
  /** The servers in Docker on this computer (tests). */
  findLocal?: () => Promise<LocalServer[]>;
  signIn: (origin: string) => Promise<boolean>;
  /** In a terminal: told the server once it is known (--server, FOLIWAKE_SERVER or the answer). */
  onServer?: (origin: string) => void;
  /** Told the server and site the folder was linked to (`connect --json`). */
  onLinked?: (linked: { server: string | null; site: string; created: boolean }) => void;
}

type Run = (server: string | null, site?: string) => Promise<number>;

function relinkOf(step: ConnectStep) {
  const ask = terminalQuestions(step.prompts, { ask: step.interactive });
  return { relink: step.relink, confirmRelink: ask.confirmRelink, pickOrg: ask.pickOrg };
}

function runner(step: ConnectStep, io: ConnectIO, folderSite: string): Run {
  const base = { cwd: step.target, env: process.env, ...relinkOf(step) };
  return async (server, site = folderSite) => {
    const on = server ?? undefined;
    if (step.linkSite) {
      const linked = await linkSite({ ...base, site: step.linkSite, server: on }, io);
      if (linked.exit === 0) step.onLinked?.({ server: linked.server, site: step.linkSite, created: false });
      return linked.exit;
    }
    const created = await createSite(
      {
        ...base,
        site,
        server: on,
        code: true,
        org: step.org,
        repository: step.repository,
        skipSettings: step.skipSettings,
      },
      io,
    );
    // Also after a failure of its settings: the site exists and the folder is linked to it.
    if (created.result) step.onLinked?.({ server: created.server, site, created: true });
    return created.exit;
  };
}

/** FOLIWAKE_SERVER as an origin, or null (a value that is no address is said and not used). */
function presetServer(): string | null {
  const typed = setting('SERVER', process.env);
  if (!typed) return null;
  try {
    return serverOrigin(typed);
  } catch (error) {
    process.stderr.write(`FOLIWAKE_SERVER is not used: ${(error as Error).message}\n`);
    return null;
  }
}

async function choicesOn(server: string, io: ConnectIO): Promise<{ mayCreate: boolean; sites: string[] } | null> {
  try {
    const { mayCreate, sites } = await connectChoices({ server, env: process.env }, io);
    return { mayCreate, sites };
  } catch (error) {
    const code = (error as { coreError?: { code: string } }).coreError?.code ?? (error as Error).message;
    const later = `connect later with \`${COMMAND} site create\` or \`site link\``;
    process.stderr.write(`${server} could not list your sites (${code}); ${later}.\n`);
    return null;
  }
}

/** Asks which server, of those that answer now. */
async function chosenServer(step: ConnectStep, known: KnownServer[], io: ConnectIO): Promise<string | null> {
  const { servers, chosen, silent } = await serverOffer(known, step.findLocal);
  for (const origin of silent) io.err(`${origin} does not answer now, so it is not offered.`);
  const wantsServer = step.wantsServer === true;
  if (wantsServer && servers.length === 0) {
    io.out(`No local server found; \`${COMMAND} docker install\` sets one up.`);
  }
  const message = wantsServer ? 'Which Foliwake server?' : 'Connect to a Foliwake server?';
  return askServer(step.prompts, servers, (typed) => serverOrigin(typed), { message, chosen, wantsServer });
}

/** Said before a new site is offered to a folder without a commit of its own. */
const NO_COMMIT =
  'This folder has no Git commit yet, so a new site would start without code. To send the code with the site, ' +
  'commit first (`git init -b main` unless the folder is a repository of its own already, `git add -A`, ' +
  `\`git commit -m "Create the site"\`) and run \`${COMMAND} connect\` again.`;

/** The connect step; its exit status, or null when nothing ran (not now, a failed sign-in, no answer). */
export async function connectStep(step: ConnectStep, io: ConnectIO): Promise<number | null> {
  const site = localSiteId(step.siteId, step.target);
  const run = runner(step, io, site);
  const asked = step.createSite || step.linkSite !== undefined;
  if (!step.interactive) return asked ? run(step.server ?? null) : null;
  // A new site that was asked for: its settings are checked before a server is asked or signed in to.
  if (step.createSite && !step.linkSite && !(await settingsAllow(step, site, io))) return 1;
  const known = await knownServers(process.env, { withCloud: cloudConfigured() });
  const server = step.server ?? presetServer() ?? (await chosenServer(step, known, io));
  if (server === null) return null;
  step.onServer?.(server);
  if (!known.some((entry) => entry.origin === server && entry.signedIn)) {
    io.out(`\nSigning in to ${server} (as \`${COMMAND} login ${server}\`).`);
    if (!(await step.signIn(server))) return null;
  }
  if (asked) return run(server);
  if (!step.committed) io.out(NO_COMMIT);
  const choices = await choicesOn(server, io);
  if (!choices) return null;
  const answer = await askConnect(step.prompts, { server, site, ...choices });
  if (!answer) return null;
  const chosen = 'create' in answer ? await newSiteId(step.prompts, site, choices.sites) : answer.link;
  if (chosen === null) return null;
  io.out('');
  return 'create' in answer ? run(server, chosen) : linkWith(step, io, chosen, server);
}

/** Whether the project's settings let a new site be created; a refusal is printed. Nothing is written. */
async function settingsAllow(step: ConnectStep, site: string, io: ConnectIO): Promise<boolean> {
  try {
    await preflightSettings({ cwd: step.target, site, skipSettings: step.skipSettings });
    return true;
  } catch (error) {
    if (!(error instanceof ConnectRefused)) throw error;
    io.err(error.message);
    return false;
  }
}

/** `id`, or with a number when a site has it already: `kitchen-2`. */
function freeSiteId(id: string, taken: readonly string[]): string {
  let free = id;
  for (let count = 2; taken.includes(free); count++) {
    const end = `-${count}`;
    free = `${id.slice(0, CREATED_SITE_ID_MAX - end.length).replace(/-+$/, '')}${end}`;
  }
  return free;
}

/** The id of the new site: the folder's when a server accepts it, else the one asked for (null: cancelled). */
async function newSiteId(prompts: PromptStreams, site: string, taken: readonly string[]): Promise<string | null> {
  const fits = createdSiteIdProblem(site) === null;
  if (fits && !taken.includes(site)) return site;
  const why = fits ? 'is taken' : 'does not fit';
  return askNewSiteId(prompts, { rejected: site, why, suggestion: freeSiteId(suggestSiteId(site), taken), taken });
}

async function linkWith(step: ConnectStep, io: ConnectIO, site: string, server: string): Promise<number> {
  const request = { cwd: step.target, env: process.env, site, server, ...relinkOf(step) };
  const linked = await linkSite(request, io);
  if (linked.exit === 0) step.onLinked?.({ server: linked.server, site, created: false });
  return linked.exit;
}

export interface LaterConnect {
  /** Where the command runs, and the new project folder. */
  cwd: string;
  target: string;
  /** The site to create, or the existing one to link (`--link-site`); null: `connect` asks. */
  site: string | null;
  link: boolean;
  /** The server, when it is known. */
  server: string | null;
}

/** The command that links the new folder later: `cd <folder> && foliwake connect --create <id> …`. */
export function laterConnectCommand({ cwd, target, site, link, server }: LaterConnect): string {
  const what = site === null ? '' : ` ${link ? '--link' : '--create'} ${shellWord(site)}`;
  return `${inFolder(target, cwd)}${COMMAND} connect${what}${onServer(server)}`;
}
