// `foliwake publish` of a preview built with new site code (foliwake/foliwake#10): the decision (code not live,
// the question, --yes without --with-code refused) and the three steps against a fake core (release the code,
// rebuild the preview from the same snapshots, publish its pages), with the report of a stop after the release.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { publishProject } from '../packages/cli/dist/project-publish.js';
import { publishAdvice } from '../packages/cli/dist/project-preview.js';
import {
  codeChoice,
  codeQuestion,
  newCodeOf,
  rebuiltDifference,
  refusalAdvice,
  sourcesMoved,
} from '../packages/cli/dist/publish-code.js';

const SERVER = 'http://127.0.0.1:9';
const SITE = 'my-site';
const REVIEWED = `sr_${'1'.repeat(32)}`;
const REBUILT = `sr_${'2'.repeat(32)}`;
const LIVE = `sr_${'3'.repeat(32)}`;
const PUBLISHED = `sr_${'4'.repeat(32)}`;
const LIVE_CODE = `cd_${'a'.repeat(64)}`;
const NEW_CODE = `cd_${'b'.repeat(64)}`;
const COMMIT = 'c'.repeat(40);
const INPUTS = { content: { snapshot: 'ss_1', sequence: 1, revision: null, selected_at: '2026-12-03T00:00:00Z' } };

function previewVersion(overrides = {}) {
  return {
    site_release: REVIEWED,
    generation: 2,
    committed_at: '2026-12-03T00:00:00Z',
    pages: null,
    inputs: INPUTS,
    code_release: LIVE_CODE,
    live_code_release: LIVE_CODE,
    prepared_for_code: NEW_CODE,
    ...overrides,
  };
}

function status(version = previewVersion(), liveCode = LIVE_CODE) {
  return { live: { site_release: LIVE, code_release: liveCode }, previewVersion: version };
}

const NEW_CODE_OF_REVIEWED = newCodeOf(status(), REVIEWED, COMMIT);

describe('the decision', () => {
  test('a preview prepared for code that is not live has new code; live code or another preview has none', () => {
    assert.deepEqual(NEW_CODE_OF_REVIEWED, {
      code: NEW_CODE,
      commit: COMMIT,
      live: { siteRelease: LIVE, code: LIVE_CODE },
      inputs: INPUTS,
    });
    assert.equal(newCodeOf(status(previewVersion({ prepared_for_code: undefined })), REVIEWED, null), null);
    assert.equal(newCodeOf(status(previewVersion(), NEW_CODE), REVIEWED, null), null);
    assert.equal(newCodeOf(status(), REBUILT, null), null);
    assert.equal(newCodeOf({ live: null, previewVersion: previewVersion() }, REVIEWED, null), null);
  });

  test('a terminal asks; --yes alone is refused naming --with-code; --yes --with-code releases', () => {
    const choice = (flags) => codeChoice(NEW_CODE_OF_REVIEWED, flags);
    assert.equal(choice({ yes: false, withCode: false, terminal: true }), 'ask');
    assert.equal(choice({ yes: false, withCode: true, terminal: true }), 'ask');
    assert.equal(choice({ yes: true, withCode: true, terminal: false }), 'release');
    const yesAlone = choice({ yes: true, withCode: false, terminal: true });
    assert.match(yesAlone.refused, /--yes alone never.*--yes --with-code/);
    assert.match(choice({ yes: false, withCode: false, terminal: false }).refused, /Not a terminal.*--with-code/);
  });

  test('the question names the code and the pages', () => {
    assert.equal(
      codeQuestion(2),
      'The preview has new site code (styles, scripts, blocks). Release it together with 2 pages? ' +
        'It changes every page of the live site.',
    );
    assert.match(codeQuestion(1), /together with 1 page\?/);
    assert.match(codeQuestion(0), /Release it \(it changes no page content\)\?/);
  });

  test('preview says that publishing releases the new code, and offers no --expect command', () => {
    const lines = publishAdvice(status(), REVIEWED, COMMIT).join('\n');
    assert.match(lines, new RegExp(`new site code \\(${NEW_CODE}, commit ccccccc\\)`));
    assert.match(lines, /changes every page of the site/);
    assert.doesNotMatch(lines, /--expect/);
    const plain = publishAdvice(status(previewVersion({ prepared_for_code: undefined })), REVIEWED, COMMIT);
    assert.match(plain.join('\n'), new RegExp(`--expect ${REVIEWED}`));
  });

  test('after a refusal: prepared-for code names the command that works, not "run preview again"', () => {
    const preparedFor = refusalAdvice({
      code: 'PUBLISH_PREVIEW_CHANGED',
      message: `Preview ${REVIEWED} was prepared for code ${NEW_CODE} (preview --code), but …`,
    });
    assert.match(preparedFor, /--yes --with-code/);
    assert.doesNotMatch(preparedFor, /run it again/);
    assert.match(refusalAdvice({ code: 'PUBLISH_CODE_CHANGED', message: '…' }), /preview` again/);
    assert.match(refusalAdvice({ code: 'PUBLISH_PREVIEW_CHANGED', message: 'The preview changed' }), /run it again/);
    assert.equal(refusalAdvice({ code: 'PUBLISH_NOT_PREVIEWED', message: '…' }), null);
    assert.equal(refusalAdvice(null), null);
  });

  test('the rebuilt preview must hold the reviewed snapshots on the released code', () => {
    const rebuilt = (overrides) =>
      previewVersion({ site_release: REBUILT, code_release: NEW_CODE, prepared_for_code: undefined, ...overrides });
    assert.equal(rebuiltDifference(rebuilt(), REBUILT, NEW_CODE_OF_REVIEWED), null);
    assert.match(rebuiltDifference(rebuilt({ site_release: LIVE }), REBUILT, NEW_CODE_OF_REVIEWED), /no longer/);
    assert.match(rebuiltDifference(rebuilt({ code_release: LIVE_CODE }), REBUILT, NEW_CODE_OF_REVIEWED), /code/);
    const otherInputs = { content: { ...INPUTS.content, snapshot: 'ss_2' } };
    assert.match(
      rebuiltDifference(rebuilt({ inputs: otherInputs }), REBUILT, NEW_CODE_OF_REVIEWED),
      /other source snapshots/,
    );
  });

  test('the sources must still select the reviewed snapshots before anything is released', () => {
    assert.equal(sourcesMoved([{ id: 'content', snapshot: 'ss_1' }], INPUTS), null);
    assert.match(sourcesMoved([{ id: 'content', snapshot: 'ss_2' }], INPUTS), /selects ss_2 now, not ss_1/);
    assert.match(sourcesMoved([], null), /not recorded/);
  });
});

/** A fake core of one site: answers what the steps ask, records every call, fails the steps a test names. */
function fakeCore({ fail = {}, liveCode = LIVE_CODE, prepared = NEW_CODE } = {}) {
  const calls = [];
  const operations = new Map();
  let current = previewVersion({ prepared_for_code: prepared ?? undefined });
  const live = { site_release: LIVE, code_release: liveCode };
  const operation = (kind, ok, result, error = null) => {
    const id = `op_${operations.size + 1}`;
    const op = { id, kind, site: SITE, state: ok ? 'succeeded' : 'failed', result, error, delivery: { state: 'done' } };
    operations.set(id, op);
    return op;
  };
  const record = (name, input) => calls.push({ name, input });
  const core = {
    channels: {
      changes: async (input) => {
        record('channels.changes', input);
        const pages = [{ id: 'home', path: '/', change: 'changed' }];
        return { preview: input.preview, live: LIVE, pages, onlyLive: [] };
      },
      preview: async (input) => {
        record('channels.preview', input);
        if (fail.preview) return operation('preview', false, null, { code: 'PREVIEW_FAILED', message: 'no' });
        const rebuilt = { site_release: REBUILT, code_release: live.code_release, prepared_for_code: undefined };
        current = previewVersion(rebuilt);
        return operation('preview', true, { siteRelease: REBUILT });
      },
      publish: async (input) => {
        record('channels.publish', input);
        if (fail.publish) return operation('publish', false, null, fail.publish);
        return operation('publish', true, { siteRelease: PUBLISHED, generation: 9 });
      },
    },
    code: {
      release: async (input) => {
        record('code.release', input);
        if (fail.release) return operation('code.release', false, null, { code: 'PUBLISH_CONFLICT', message: 'moved' });
        live.code_release = input.code;
        return operation('code.release', true, { siteRelease: `sr_${'5'.repeat(32)}` });
      },
    },
    sites: { status: async () => ({ live: { ...live }, previewVersion: current }) },
    sources: {
      list: async () => ({ sources: [{ id: 'content', selected: { snapshot: fail.moved ? 'ss_9' : 'ss_1' } }] }),
    },
    operations: { wait: async (input) => operations.get(input.id) },
  };
  const writes = () => calls.filter((call) => !['channels.changes'].includes(call.name)).map((call) => call.name);
  return { core, calls, writes };
}

describe('publish in a linked folder', () => {
  let root;
  let cwd;
  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-publish-code-'));
  });
  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function linkedFolder() {
    cwd = await mkdtemp(path.join(root, 'site-'));
    await mkdir(path.join(cwd, '.foliwake'));
    await writeFile(
      path.join(cwd, '.foliwake', 'connection.json'),
      JSON.stringify({ server: SERVER, site: SITE, org: 'acme-org' }),
    );
    const last = { server: SERVER, site: SITE, siteRelease: REVIEWED, commit: COMMIT, at: '2026-12-03T00:00:00Z' };
    await writeFile(path.join(cwd, '.foliwake', 'last-preview.json'), JSON.stringify(last));
    return cwd;
  }

  async function publish(fake, { yes = false, withCode = false, answer = null } = {}) {
    const dir = await linkedFolder();
    const out = [];
    const err = [];
    const questions = [];
    const confirm = answer === null ? null : async (question) => (questions.push(question), answer);
    const io = { out: (text = '') => out.push(text), err: (text = '') => err.push(text), callerFor: () => fake.core };
    const outcome = await publishProject({ cwd: dir, env: {}, paths: [], yes, withCode, confirm }, io);
    return { outcome, out: out.join('\n'), err: err.join('\n'), questions, dir };
  }

  const lastPreview = async (dir) =>
    JSON.parse(await readFile(path.join(dir, '.foliwake', 'last-preview.json'), 'utf8'));

  test('yes in a terminal: release the code, rebuild the preview, publish its pages', async () => {
    const fake = fakeCore();
    const run = await publish(fake, { answer: true });
    assert.equal(run.outcome.exit, 0, run.err);
    assert.deepEqual(run.questions, [codeQuestion(1)]);
    assert.deepEqual(fake.writes(), ['code.release', 'channels.preview', 'channels.publish']);
    const release = fake.calls.find((call) => call.name === 'code.release').input;
    assert.deepEqual(release, { site: SITE, code: NEW_CODE, expect: { live: LIVE }, sourceRevision: COMMIT });
    const rebuild = fake.calls.find((call) => call.name === 'channels.preview').input;
    assert.deepEqual(rebuild, { site: SITE, pages: null, expect: { preview: REVIEWED } });
    const published = fake.calls.find((call) => call.name === 'channels.publish').input;
    assert.deepEqual(published, { site: SITE, pages: ['home'], expect: { preview: REBUILT } });
    assert.equal(run.outcome.code, NEW_CODE);
    assert.match(run.out, /Published 1 page with the new code: live is release 9/);
    assert.equal((await lastPreview(run.dir)).siteRelease, REBUILT);
  });

  test('no in a terminal: nothing happens, and the commands to do it by hand are printed', async () => {
    const fake = fakeCore();
    const run = await publish(fake, { answer: false });
    assert.equal(run.outcome.exit, 0);
    assert.deepEqual(fake.writes(), []);
    assert.match(run.out, /Nothing was published/);
    assert.match(run.out, new RegExp(`code release ${NEW_CODE} --expect ${LIVE}`));
    assert.match(run.out, /foliwake preview/);
    assert.equal(run.outcome.code, null);
  });

  test('--yes without --with-code is refused before anything changes', async () => {
    const fake = fakeCore();
    const run = await publish(fake, { yes: true });
    assert.equal(run.outcome.exit, 1);
    assert.deepEqual(fake.writes(), []);
    assert.match(run.err, /--yes --with-code/);
  });

  test('--yes --with-code releases and publishes without asking', async () => {
    const fake = fakeCore();
    const run = await publish(fake, { yes: true, withCode: true });
    assert.equal(run.outcome.exit, 0, run.err);
    assert.deepEqual(fake.writes(), ['code.release', 'channels.preview', 'channels.publish']);
  });

  test('sources moved since the preview: refused before the code release', async () => {
    const fake = fakeCore({ fail: { moved: true } });
    const run = await publish(fake, { yes: true, withCode: true });
    assert.equal(run.outcome.exit, 1);
    assert.deepEqual(fake.writes(), []);
    assert.match(run.err, /Nothing was released or published/);
  });

  test('a refused code release leaves live unchanged and says so', async () => {
    const fake = fakeCore({ fail: { release: true } });
    const run = await publish(fake, { yes: true, withCode: true });
    assert.equal(run.outcome.exit, 1);
    assert.deepEqual(fake.writes(), ['code.release']);
    assert.match(run.err, /Live is unchanged/);
    assert.equal(run.outcome.code, null);
  });

  test('pages refused after the code release: the live code, and how to finish or roll back', async () => {
    const refusal = { code: 'PUBLISH_PREVIEW_CHANGED', message: 'The preview changed' };
    const fake = fakeCore({ fail: { publish: refusal } });
    const run = await publish(fake, { yes: true, withCode: true });
    assert.equal(run.outcome.exit, 1);
    assert.deepEqual(fake.writes(), ['code.release', 'channels.preview', 'channels.publish']);
    assert.match(run.err, new RegExp(`Code ${NEW_CODE} is live now, but the pages were not published`));
    assert.match(run.err, new RegExp(`publish --expect ${REBUILT}`));
    assert.match(run.err, new RegExp(`code rollback ${LIVE_CODE} --latest-live`));
    assert.equal(run.outcome.code, NEW_CODE);
  });

  test('a failed rebuild after the code release: finish with a new preview', async () => {
    const fake = fakeCore({ fail: { preview: true } });
    const run = await publish(fake, { yes: true, withCode: true });
    assert.equal(run.outcome.exit, 1);
    assert.deepEqual(fake.writes(), ['code.release', 'channels.preview']);
    assert.match(run.err, /is live now.*rebuilding the preview did not succeed/);
    assert.match(run.err, /Finish with `foliwake preview`, review it, then `foliwake publish`/);
  });

  test('a preview on live code publishes its pages as before, worded "Publishing 1 page failed"', async () => {
    const refusal = { code: 'PUBLISH_PREVIEW_CHANGED', message: `was prepared for code ${NEW_CODE} (preview --code)` };
    const fake = fakeCore({ prepared: null, fail: { publish: refusal } });
    const run = await publish(fake, { yes: true });
    assert.equal(run.outcome.exit, 1);
    assert.deepEqual(fake.writes(), ['channels.publish']);
    assert.match(run.err, /^Publishing 1 page failed \(failed: PUBLISH_PREVIEW_CHANGED/);
    assert.match(run.err, /--yes --with-code/);
    assert.doesNotMatch(run.err, /run it again/);
  });
});
