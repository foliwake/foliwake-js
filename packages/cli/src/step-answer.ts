// The answer of a long step the server runs inside one request (`migration.prepare`, `migration.commit`). A large
// site can take longer than a proxy on the way allows: the answer is then lost while the server goes on. The step is
// never sent again; its outcome is read from the site's operations (`sites.status`), where the server records it.
import type { CoreCaller, OperationResult, SiteStatus } from './core-types.js';

const POLL_MS = 2_000;
const LIMIT_MS = 10 * 60 * 1000;
/** A request that arrived is recorded well before this; later it counts as never received. */
const RECORDED_WITHIN_MS = 2 * 60 * 1000;
/** Status answers that may fail in a row before the server counts as gone. */
const MAX_SILENCE = 5;

const SUCCEEDED: ReadonlySet<string> = new Set(['done', 'committed', 'invalidation_pending', 'noop']);
const REFUSED: ReadonlySet<string> = new Set(['failed', 'conflict', 'superseded']);

type OperationRow = SiteStatus['operations'][number];

/** What a step answered. `unknown`: the server did not say whether it finished. */
export interface StepAnswer {
  outcome: 'succeeded' | 'refused' | 'unknown';
  /** Why it did not succeed, as one clause. */
  reason: string;
  code: string | null;
  siteRelease: string | null;
  generation: number | null;
  refreshPending: boolean;
}

/** The step as the server records it: its kind and code, and the site as it was before the step was sent. */
export interface Step {
  site: string;
  kind: 'preview' | 'site_migration';
  code: string;
  before: SiteStatus;
}

export interface Clock {
  now: () => number;
  sleep: (ms: number) => Promise<unknown>;
}

const CLOCK: Clock = {
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

const refused = (code: string | null, reason: string): StepAnswer => ({
  outcome: 'refused',
  reason,
  code,
  siteRelease: null,
  generation: null,
  refreshPending: false,
});

const unknown = (reason: string): StepAnswer => ({ ...refused(null, reason), outcome: 'unknown' });

const outcomeOf = (state: string): StepAnswer['outcome'] => {
  if (SUCCEEDED.has(state)) return 'succeeded';
  return REFUSED.has(state) ? 'refused' : 'unknown';
};

function reasonOf(result: OperationResult): string {
  const problems = result.diagnostics.map((item) => `${item.file}:${item.line}: ${item.message}`);
  const lead = `${result.code ?? result.state}: ${result.message ?? 'no message'}`;
  return [lead, ...problems].join('\n  ');
}

const answered = (result: OperationResult): StepAnswer => ({
  outcome: outcomeOf(result.state),
  reason: reasonOf(result),
  code: result.code,
  siteRelease: result.siteRelease,
  generation: result.generation,
  refreshPending: result.delivery?.state === 'pending',
});

const recorded = (row: OperationRow): StepAnswer => ({
  outcome: outcomeOf(row.state),
  reason: row.message ?? row.state,
  code: null,
  siteRelease: row.site_release,
  generation: row.generation,
  refreshPending: row.state === 'invalidation_pending',
});

/** The step's own operation: one the site did not have before, of the same kind and code. */
function operationOf(step: Step, status: SiteStatus): OperationRow | null {
  const earlier = new Set(step.before.operations.map((row) => row.operation_id));
  const own = status.operations.filter(
    (row) => !earlier.has(row.operation_id) && row.kind === step.kind && row.code_release === step.code,
  );
  return own.at(-1) ?? null;
}

async function lookUp(core: CoreCaller, step: Step, lost: string, clock: Clock): Promise<StepAnswer> {
  const started = clock.now();
  let deadline = started + RECORDED_WITHIN_MS;
  let silent = 0;
  while (clock.now() < deadline && silent < MAX_SILENCE) {
    const status = await core.sites.status({ site: step.site }).catch(() => null);
    silent = status ? 0 : silent + 1;
    const row = status && operationOf(step, status);
    if (row && outcomeOf(row.state) !== 'unknown') return recorded(row);
    if (row) deadline = started + LIMIT_MS;
    await clock.sleep(POLL_MS);
  }
  return unknown(lost);
}

type CoreRefusal = { code: string; message: string };

const coreErrorOf = (error: unknown): CoreRefusal | null =>
  (error as { coreError?: CoreRefusal } | null)?.coreError ?? null;

/** Sends the step once and returns its answer; a refusal is an answer too, anything else that is thrown is not. */
export async function answerOf(
  core: CoreCaller,
  step: Step,
  send: () => Promise<OperationResult>,
  clock: Clock = CLOCK,
): Promise<StepAnswer> {
  try {
    return answered(await send());
  } catch (error) {
    const coreError = coreErrorOf(error);
    if (!coreError) throw error;
    const reason = `${coreError.code}: ${coreError.message}`;
    if (coreError.code === 'SERVER_UNREACHABLE') return lookUp(core, step, reason, clock);
    return refused(coreError.code, reason);
  }
}
