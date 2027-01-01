// A stand-in for the Foliwake engine's `foliwake`: it registers a fake local runtime, then runs this package's
// main. Every local call is written to stderr as `local: <procedure> <input JSON>`, so tests see where calls went.
import { existsSync } from 'node:fs';
import path from 'node:path';

import { registerLocalRuntime } from '@foliwake/cli/local-runtime';

import * as answers from './cli-answers.js';

const trace = (line) => process.stderr.write(`local: ${line}\n`);

class FakeLocalFailure extends Error {}

const RECOVERED = {
  interrupted: 0,
  live: null,
  pendingInvalidations: 0,
  blockWarnings: [],
  cacheRefresh: { state: 'none' },
};

/** `FAKE_OPEN`: the changes that stopped on their way to live, as JSON; `FAKE_UNREAD`: they cannot be read. */
const open = JSON.parse(process.env.FAKE_OPEN ?? '[]');
const recover = ({ liveWrites }) => {
  const isOpen = liveWrites && open.some((write) => !liveWrites.includes(write.operation_id));
  if (isOpen) throw Object.assign(new FakeLocalFailure('not confirmed'), { code: 'RECOVERY_NOT_CONFIRMED' });
  return { engine: RECOVERED, operations: [] };
};

const ANSWERS = {
  whoami: () => ({ principal: 'operator', installation: true, memberships: [] }),
  'sites.list': () => answers.sitesList,
  'sites.status': (input) => {
    if (input.site === 'broken' || process.env.FAKE_UNREAD) throw new FakeLocalFailure('the fake engine failed');
    return { ...answers.siteStatus, operations: open };
  },
  'operations.recover': recover,
};

const caller = (prefix = []) =>
  new Proxy(() => {}, {
    get: (_target, key) => (typeof key === 'string' && key !== 'then' ? caller([...prefix, key]) : undefined),
    apply: async (_target, _this, [input]) => {
      const name = prefix.join('.');
      trace(`${name} ${JSON.stringify(input ?? null)}`);
      return ANSWERS[name](input ?? {});
    },
  });

/** `FAKE_NAMED`: what the working files name, as JSON; `{ "refuses": <code> }` fails so; unset: an older engine. */
const named = process.env.FAKE_NAMED === undefined ? null : JSON.parse(process.env.FAKE_NAMED);
const readNamed = async (options) => {
  trace(`namedPictures ${JSON.stringify(options)}`);
  if (named.refuses) throw Object.assign(new FakeLocalFailure('the project was refused'), { code: named.refuses });
  return { pages: 5, named: [], unread: [], elsewhere: [], ...named };
};

/** `FAKE_REFERENCES`: what the check of the working files says, as JSON, in the same way. */
const references = process.env.FAKE_REFERENCES === undefined ? null : JSON.parse(process.env.FAKE_REFERENCES);
const checkReferences = async (options) => {
  trace(`assetReferences ${JSON.stringify(options)}`);
  if (references.refuses) {
    throw Object.assign(new FakeLocalFailure('the project was refused'), { code: references.refuses });
  }
  const catalog = { state: 'answered', by: options.server };
  const nothing = { problems: [], former: [], unread: [], elsewhere: [] };
  return { pages: 5, references: 7, catalog, complete: true, ...nothing, ...references };
};

/** `FAKE_DRAFTS`: where the drafts of the project are, as JSON, or `{ "refuses": <code> }`; unset: an older engine. */
const drafts = process.env.FAKE_DRAFTS === undefined ? null : JSON.parse(process.env.FAKE_DRAFTS);
const tellDrafts = async (options) => {
  trace(`projectDrafts ${JSON.stringify(options)}`);
  if (drafts.refuses) throw Object.assign(new FakeLocalFailure('the project was refused'), { code: drafts.refuses });
  return drafts.none ? null : drafts;
};

/**
 * The project that the working files are of, when a test says nothing of drafts: its code is beside the configuration
 * the command names, else in this folder, and the drafts are at the usual place. `noProjects`: an engine that is older.
 */
const usualDrafts = async ({ config }) => {
  if (named.noConfig) return null;
  const codeRoot = config?.endsWith('.json') ? path.dirname(path.resolve(config)) : process.cwd();
  const step = (at) => ({
    path: path.join(codeRoot, at),
    shown: path.relative(process.cwd(), path.join(codeRoot, at)),
  });
  const guarded = ['.foliwake', '.foliwake/drafts'].map(step);
  return { drafts: { ...guarded[1], guarded, isNamed: false }, former: null, codeRoot };
};
const usual = named === null || named.noProjects ? {} : { projectDrafts: usualDrafts };

registerLocalRuntime({
  ...(drafts === null ? usual : { projectDrafts: tellDrafts }),
  ...(named === null ? {} : { namedPictures: readNamed }),
  ...(references === null ? {} : { assetReferences: checkReferences }),
  folderConfig: (cwd) => existsSync(path.join(cwd, 'foliwake.config.json')),
  open: (options) => {
    trace(`open ${JSON.stringify(options)}`);
    return {
      core: caller(),
      sites: async () => [{ id: 'my-site' }],
      settleDelayMs: async () => 1000,
      breakLock: async (site) => {
        trace('breakLock');
        if (process.env.FAKE_NO_LOCK) return 'No state lock was held.';
        return `Removed the state lock of ${site} (fake).`;
      },
      close: async () => trace('close'),
    };
  },
  failure: async (error) => {
    const known = error instanceof FakeLocalFailure;
    const code = known ? (error.code ?? 'FAKE_LOCAL') : 'INTERNAL';
    return { coreError: { code, category: 'internal', retryable: false, message: error.message }, cause: error };
  },
  timed: (name, options, fn) => {
    if (options.requested) trace(`timed ${name}`);
    return fn();
  },
  traced: (name, fn) => {
    trace(`traced ${name}`);
    return fn();
  },
  created: async (folder) => {
    trace(`created ${path.basename(folder)}`);
    return null;
  },
  dev: async (options) => {
    trace(`dev ${JSON.stringify(options)}`);
    return options.port === 3997 ? 2 : 0;
  },
});

// Loaded after the registration: the commands read it when their modules load.
const { main } = await import('@foliwake/cli');
process.exitCode = await main(process.argv.slice(2));
