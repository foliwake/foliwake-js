// `release rollback` without a release: one step back. It undoes the latest change to live, as the dashboard's
// Undo does: the release live before the current one (its `parent` on the committed chain) becomes live again,
// as a new release. Whatever made the current release (a publication, an unpublication, a code release, a
// migration or a rollback), one step back returns to what was live just before it; so a second step back after
// a rollback undoes that rollback.
//
// The engine picks that release (`channels.rollbackChanges` with `before`: the live release) and says what it
// changes. Two guards keep it from acting on a live release nobody saw: the plan must be for the live release
// this command read (else live moved in between), and the rollback itself expects that live release
// (`expect.live`), so the server refuses it when live moves after the plan. The role is the server's to check
// (`release.rollback`); `sites.access` only lets the command say so before it asks.
import type { CoreCaller } from '@foliwake/core-contract';

import type { RollbackPlan, SiteStatus } from './core-types.js';
import { collect, refuse } from './redirects/read.js';
import { CoreFailure } from './remote/core-failure.js';
import { COMMAND } from './settings.js';

/** A step back that can be shown and confirmed: the plan, and the live release as status read it. */
export interface StepBack {
  plan: RollbackPlan;
  /** The generation of the live release (the rollback makes the next one). */
  generation: number;
}

/** Why there is no step back to show: a sentence for people. */
export class StepBackRefused extends Error {}

type Live = NonNullable<SiteStatus['live']>;

const LIVE_MOVED =
  'Live changed while this command read it (another publication or rollback); nothing was changed. ' +
  `Look at \`${COMMAND} site status\` and run it again.`;

const NOT_LIVE = 'Nothing is live yet, so there is no earlier release to go back to.';

const FIRST =
  'The live release is the first one of this site: there is no release before it to go back to. ' +
  `To take pages off live, use \`${COMMAND} project unpublish\`.`;

const ROLE =
  'Your role may not make an earlier release live: that needs an admin, or a developer allowed to change live.';

/** The live release, refused when there is none or when it is not the one the caller expected. */
async function liveRelease(core: CoreCaller, site: string, expected: string | undefined): Promise<Live> {
  const { live } = await core.sites.status({ site });
  if (!live) throw new StepBackRefused(NOT_LIVE);
  if (expected !== undefined && expected !== live.site_release) throw new StepBackRefused(LIVE_MOVED);
  return live;
}

/** A rollback comparison pages only its redirect rows. Every page must describe the same releases. */
export async function rollbackComparison(
  core: CoreCaller,
  input: Parameters<CoreCaller['channels']['rollbackChanges']>[0],
) {
  const read = core.channels.rollbackChanges;
  let first: RollbackPlan;
  try {
    first = await read(input);
  } catch (error) {
    if (!(error instanceof CoreFailure) || error.coreError.code !== 'PROCEDURE_UNKNOWN') throw error;
    if ('to' in input && input.to) return null;
    throw new StepBackRefused('This server cannot compare releases. Name a release ID to roll back.');
  }
  const initial = first.redirects;
  if (!initial) return first;
  const redirects = await collect(
    async (cursor) => {
      if (!cursor) return initial;
      const next = await read({ ...input, cursor });
      if (next.live !== first.live || next.to !== first.to || !next.redirects)
        refuse('The rollback comparison changed.');
      return next.redirects;
    },
    (page) => page.rows,
    (page) => [page.changes, page.complete],
    true,
    'the redirects this rollback changes',
  );
  return { ...first, redirects };
}

/** The first release has no parent: the engine would answer ROLLBACK_NO_EARLIER; say it in our words first. */
async function planBefore(core: CoreCaller, site: string, live: Live): Promise<RollbackPlan> {
  if (live.parent === null) throw new StepBackRefused(FIRST);
  const plan = await rollbackComparison(core, { site, before: live.site_release });
  if (!plan || plan.live !== live.site_release) throw new StepBackRefused(LIVE_MOVED);
  return plan;
}

/**
 * The step back from live: which release goes live again and what that changes. `expected`: the live release
 * the caller saw (`--expect`); refused when live is another one.
 */
export async function readStepBack(core: CoreCaller, site: string, expected?: string): Promise<StepBack> {
  const live = await liveRelease(core, site, expected);
  return { plan: await planBefore(core, site, live), generation: live.generation };
}

/** Why this caller may not roll back, before asking (null: allowed, or not known: the server decides). */
export async function roleRefusal(core: CoreCaller, site: string): Promise<string | null> {
  try {
    const access = await core.sites.access({ site });
    return access.actions['release.rollback'] === false ? ROLE : null;
  } catch {
    return null;
  }
}

/** The lead line: which release goes live again, and what it becomes. */
export function stepBackLead(site: string, { plan, generation }: StepBack): string {
  return (
    `One step back on ${site}: release ${generation - 1} (${plan.to}), live before release ${generation}, ` +
    `becomes live again as release ${generation + 1}.`
  );
}

/** The question asked in a terminal. */
export const stepBackQuestion = ({ plan }: StepBack): string => `Make ${plan.to} live again?`;
