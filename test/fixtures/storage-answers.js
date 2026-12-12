// The answers of a fake server for the storage commands: the summary, checks, plans and move views of one site
// (`my-site`, on this server's disk, moving to Cloudflare R2). Key variables by name only, as the engine answers.
import { AT, operation } from './cli-answers.js';

export const MOVE_ID = `sm_${'c'.repeat(32)}`;
export const OLD_MOVE_ID = `sm_${'d'.repeat(32)}`;
export const ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
const MIB = 1024 * 1024;

export const summary = {
  site: 'my-site',
  kind: 'r2',
  details: 'shown',
  endpoint: `https://${ACCOUNT_ID}.r2.cloudflarestorage.com`,
  bucket: 'my-site-r2',
  region: 'auto',
  accountId: ACCOUNT_ID,
  keyIdEnv: 'MY_SITE_R2_KEY_ID',
  secretEnv: 'MY_SITE_R2_SECRET',
  keys: { keyId: 'set', secret: 'missing' },
  usage: { objects: 1200, bytes: 50 * MIB, truncated: false, countedAt: AT },
  lastCheck: { at: AT, read: true, write: true, by: 'manual' },
  previous: {
    move: OLD_MOVE_ID,
    kind: 'local',
    state: 'kept',
    folder: '/data/storage/my-site',
    objects: 1100,
    bytes: 48 * MIB,
    asOf: AT,
    keys: null,
  },
  canMove: false,
  moveUnavailable: {
    code: 'STORAGE_PREVIOUS_KEPT',
    category: 'refused',
    retryable: false,
    message: 'The old copy is kept.',
  },
};

const step = (id, ok, extra = {}) => ({ id, ok, ...extra });

export const storageCheck = {
  ok: true,
  kind: 'r2',
  steps: ['env', 'reach', 'list', 'write', 'read', 'conditional', 'delete'].map((id) => step(id, true)),
  checkedAt: AT,
  usage: { objects: 1201, bytes: 51 * MIB, truncated: false, countedAt: AT },
};

export const targetCheck = {
  ok: true,
  kind: 'r2',
  steps: ['env', 'reach', 'list', 'empty', 'write', 'read', 'conditional', 'delete'].map((id) => step(id, true)),
  endpoint: `https://${ACCOUNT_ID}.r2.cloudflarestorage.com`,
  region: 'auto',
  ownCopy: false,
  checkedAt: AT,
  checkedWith: 'NEW_R2_KEY_ID',
};

export const failedTargetCheck = {
  ...targetCheck,
  ok: false,
  steps: [
    step('env', true),
    step('reach', false, { code: 'STORAGE_TARGET_CHECK_FAILED', message: 'The bucket refused the key.' }),
    step('list', null),
  ],
};

export const plan = {
  site: 'my-site',
  confirm: 'my-site',
  expect: { from: 'fp_local_0123' },
  from: { kind: 'local', folder: '/data/storage/my-site' },
  to: { kind: 'r2', bucket: 'new-r2-bucket', endpoint: `https://${ACCOUNT_ID}.r2.cloudflarestorage.com` },
  objects: 1200,
  bytes: 50 * MIB,
  truncated: false,
  includes: { live: true, preview: true, branchPreviews: 2, media: 300, codeReleases: 4, releases: 9 },
  largestObjectBytes: 3 * MIB,
  unfinishedOperations: 0,
  ontoPrevious: false,
  resume: null,
  warnings: [{ code: 'WORKER_MAY_READ_OLD_BUCKET', message: 'A Worker may still read the old bucket.' }],
  problem: null,
};

export const refusedPlan = {
  ...plan,
  problem: { code: 'STORAGE_MOVING', category: 'busy', retryable: true, message: 'A move is not finished.' },
};

/** A move view in `state`; `done` has switched over and ended. */
export function moveView(state, overrides = {}) {
  const done = state === 'done';
  return {
    id: MOVE_ID,
    state,
    step: done ? 'caches' : 'copy',
    from: { kind: 'local' },
    to: { kind: 'r2' },
    objects: { total: 1200, copied: done ? 1200 : 600, verified: done ? 1200 : 500 },
    bytes: { total: 50 * MIB, copied: done ? 50 * MIB : 25 * MIB },
    pausePublishing: false,
    startedAt: AT,
    updatedAt: AT,
    ...(done ? { finishedAt: AT, switchedAt: AT } : {}),
    operation: 'op_move',
    stalled: false,
    can: { stop: state === 'running', resume: ['stopped', 'failed'].includes(state), cancel: state === 'stopped' },
    serving: done ? 'to' : 'from',
    ...overrides,
  };
}

export const moveResult = {
  site: 'my-site',
  move: MOVE_ID,
  from: { kind: 'local' },
  to: { kind: 'r2' },
  objects: 1200,
  bytes: 50 * MIB,
  copied: 1150,
  alreadyThere: 50,
  switchedAt: AT,
  resumed: false,
  pausedPublishing: true,
  caches: [
    { target: 'varnish', ok: true },
    { target: 'cloudflare', ok: false },
  ],
};

export const cancelResult = {
  site: 'my-site',
  move: MOVE_ID,
  deleted: 600,
  bindingRestored: false,
  refsRestored: 0,
  refsLeftChanged: 0,
};

export const removePlan = {
  site: 'my-site',
  confirm: 'my-site',
  previous: { move: OLD_MOVE_ID, kind: 'local', folder: '/data/storage/my-site' },
  objects: 1100,
  bytes: 48 * MIB,
  asOf: AT,
  keys: null,
  problem: null,
};

export const removeResult = { site: 'my-site', move: OLD_MOVE_ID, kind: 'local', deleted: 1100 };

/** The operation of a storage kind, as `operations.get` and `operations.wait` answer it. */
export const storageOperation = (kind, result, state = 'succeeded') => ({
  ...operation(kind, result, state),
  id: 'op_move',
});
