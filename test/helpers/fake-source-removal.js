// A site on the fake server from which a source is removed, with the answers of the engine: `sources.removePlan` tells
// the state it is in, `sources.remove` goes one step on and refuses an `expect` that is not of now, and a preview is an
// operation that ends when it is waited for. The writes are recorded in `writes`.
import { failure, startFakeCoreServer } from './fake-core-server.js';

export const SITE = 'my-site';
export const SOURCE = 'old-docs';
const NOW = '2026-12-29T10:00:00.000Z';
export const REMOVABLE = '2027-01-05T10:00:00.000Z';

const HEAD = { plugin: 'git-markdown', credentials: ['OLD_DOCS_TOKEN'] };
const BEFORE = 'The preview was made before the removal. Make a preview of every page, then run the removal again.';
const FINAL = { code: 'SOURCE_REMOVE_FINAL', message: 'A removal cannot be undone.' };

const FRESH = {
  /** When it was taken out; null: it was not. */
  retired: null,
  inSettings: true,
  /** The settings cannot be written there. */
  isStuck: false,
  revision: 'sha256:1',
  preview: 'sr_1',
  /** Whether the preview was made after the removal, and was compared. */
  isNew: false,
  isChecked: false,
  /** What is wrong with a new preview. */
  difference: null,
  /** Lost removals. */
  lost: [],
  refusals: [],
  hasFiles: true,
};

const problemOf = ({ isNew, difference }) => (isNew ? difference : BEFORE);

function nextOf(state) {
  if (state.refusals.length > 0) return 'blocked';
  if (state.lost.length > 0 || !state.retired || state.inSettings) return 'remove';
  if (!state.isChecked) return problemOf(state) ? 'preview' : 'remove';
  return state.hasFiles ? 'wait' : 'done';
}

function previewOf(state) {
  if (!state.retired) return {};
  const problem = state.isChecked ? null : problemOf(state);
  return { preview: { release: state.preview, problem, checked: state.isChecked } };
}

function warningsOf({ lost, retired }) {
  if (lost.length > 0) return [{ code: 'SOURCE_REMOVE_REPAIR', message: 'Only the lost removals are written back.' }];
  return retired ? [] : [FINAL];
}

export const planOf = (state) => ({
  site: SITE,
  source: SOURCE,
  ...HEAD,
  next: nextOf(state),
  expect: { revision: state.revision, preview: state.preview, repair: state.lost },
  ...(state.retired ? { retired: { at: state.retired, by: 'account:acc_owner' } } : {}),
  inSettings: state.inSettings,
  pages: { live: 0, previewOnly: state.isNew ? 0 : 3, owned: 3 },
  ...previewOf(state),
  files: {
    snapshots: state.hasFiles ? 2 : 0,
    bytes: state.hasFiles ? 2048 : 0,
    removableAfter: state.retired ? REMOVABLE : null,
  },
  refusals: state.refusals,
  warnings: warningsOf(state),
});

const isSame = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function refuseOutdated(state, expect) {
  const changed = 'What the removal would do changed since the plan was shown; nothing was changed.';
  if (!isSame(state.lost, expect.repair)) throw failure('SOURCE_REMOVE_CHANGED', 'conflict', changed);
  if (state.revision !== expect.revision) throw failure('CONFIG_CONFLICT', 'conflict', 'The site settings changed.');
  if (state.preview !== expect.preview) throw failure('SOURCE_REMOVE_CHANGED', 'conflict', changed);
}

function goOn(state) {
  if (state.lost.length > 0) {
    if (state.lost.includes(SOURCE)) state.retired ??= NOW;
    state.lost = [];
    return;
  }
  state.retired ??= NOW;
  if (state.inSettings && !state.isStuck) Object.assign(state, { inSettings: false, revision: 'sha256:2' });
  if (problemOf(state) === null) state.isChecked = true;
}

const operationOf = ({ id, state, error }) => ({
  id,
  kind: 'preview',
  org: 'acme-org',
  site: SITE,
  state,
  cancellable: false,
  cancelRequested: false,
  startedAt: NOW,
  ...(state === 'succeeded' ? { result: { siteRelease: `sr_${id}`, diagnostics: [], warnings: [] } } : {}),
  ...(error ? { error } : {}),
});

/** The preview is the new one, unless it is to fail. */
function finish(operation, state) {
  if (operation.state !== 'running') return;
  if (state.previewError) Object.assign(operation, { state: 'failed', error: state.previewError });
  else {
    operation.state = 'succeeded';
    Object.assign(state, { preview: `sr_${operation.id}`, isNew: state.retired !== null });
  }
}

/**
 * `state`: what differs from a source that can be removed. `lose`: the writes whose answer never comes, once each,
 * although the work is done; with `drop`, nothing is done either. `at`: called before a request is answered.
 */
export async function removalServer({
  state: given = {},
  lose = [],
  drop = [],
  at = {},
  answers = {},
  ...options
} = {}) {
  const state = { ...FRESH, ...given };
  const writes = [];
  const operations = [];
  const left = { lose: [...lose], drop: [...drop] };

  const isListed = (list, name) => {
    const index = list.indexOf(name);
    if (index >= 0) list.splice(index, 1);
    return index >= 0;
  };
  const write = (name, work) => (input) => {
    writes.push({ name, input });
    at[name]?.(state, writes);
    if (isListed(left.drop, name)) throw new Error('no answer');
    const answer = work(input);
    if (isListed(left.lose, name)) throw new Error('no answer');
    return answers[name]?.(answer) ?? answer;
  };
  const remove = ({ expect }) => {
    refuseOutdated(state, expect);
    goOn(state);
    return planOf(state);
  };
  const preview = ({ expect }) => {
    if (expect.preview !== state.preview) throw failure('PREVIEW_CHANGED', 'conflict');
    const operation = { id: `op_${operations.length + 1}`, state: 'running' };
    operations.push(operation);
    return operationOf(operation);
  };
  const wait = ({ id }) => {
    const operation = operations.find((one) => one.id === id);
    finish(operation, state);
    return operationOf(operation);
  };
  const plan = () => {
    at['sources.removePlan']?.(state, writes);
    return answers['sources.removePlan']?.(planOf(state)) ?? planOf(state);
  };
  const handlers = {
    'sources.removePlan': plan,
    'sources.remove': write('sources.remove', remove),
    'channels.preview': write('channels.preview', preview),
    'operations.wait': wait,
    'operations.list': () => ({ site: SITE, operations: operations.map(operationOf) }),
  };
  const server = await startFakeCoreServer({ handlers, ...options });
  return { ...server, state, writes, operations, written: () => writes.map(({ name }) => name) };
}
