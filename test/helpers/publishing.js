// A linked project folder and `publish` in it against a fake core (fake-release-core.js), for the tests of publishing
// with new site code: the folder's last preview is the reviewed one, and each page has a file.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before } from 'node:test';

import { publishProject } from '../../packages/cli/dist/project-publish.js';
import { COMMIT, FIRST_LIVE, REVIEWED, SITE } from './fake-release-core.js';

const SERVER = 'http://127.0.0.1:9';
export const LIVE = { home: 'old home', notes: 'old notes' };
export const EDITED = { home: 'new home', notes: 'old notes', two: 'a new page' };

let root;
before(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'foliwake-publishing-'));
});
after(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A linked folder whose last preview is the reviewed one, with a file for each page. */
async function linkedFolder() {
  const cwd = await mkdtemp(path.join(root, 'site-'));
  const write = (name, value) => writeFile(path.join(cwd, '.foliwake', name), JSON.stringify(value));
  await mkdir(path.join(cwd, '.foliwake'));
  await mkdir(path.join(cwd, 'content'));
  await write('connection.json', { server: SERVER, site: SITE, org: 'acme-org' });
  await write('last-preview.json', { server: SERVER, site: SITE, siteRelease: REVIEWED, commit: COMMIT, at: '' });
  for (const id of ['home', 'notes', 'two'])
    await writeFile(path.join(cwd, 'content', `${id}.md`), `---\nid: ${id}\n---\n\n# ${id}\n`);
  return cwd;
}

export async function publish(fake, options = {}) {
  const {
    paths = [],
    pages = [],
    yes = true,
    withCode = true,
    answer = null,
    expect,
    cwd = await linkedFolder(),
  } = options;
  const out = [];
  const err = [];
  const questions = [];
  /** All that was printed, and `?` for a question, in their order. */
  const events = [];
  const ask = async (question) => {
    questions.push(question);
    events.push('?');
    return Array.isArray(answer) ? answer[questions.length - 1] : answer;
  };
  const print =
    (lines) =>
    (text = '') => (lines.push(text), events.push(text));
  const io = { out: print(out), err: print(err), callerFor: () => fake.core };
  const confirm = answer === null ? null : ask;
  const outcome = await publishProject({ cwd, env: {}, paths, pages, expect, yes, withCode, confirm }, io);
  return { outcome, out: out.join('\n'), err: err.join('\n'), questions, events, cwd };
}

export const lastPreview = async (cwd) =>
  JSON.parse(await readFile(path.join(cwd, '.foliwake', 'last-preview.json'), 'utf8')).siteRelease;

export const assertLiveUnchanged = (fake, run) => {
  assert.equal(run.outcome.exit, 1, run.out);
  assert.equal(fake.site.live.id, FIRST_LIVE);
  assert.match(run.err, /Neither the code nor the pages went live/);
  assert.equal(run.outcome.code, null);
  assert.deepEqual(run.outcome.pages, []);
  assert.equal(run.outcome.siteRelease, null);
};

/**
 * After a refusal the folder still expects the preview that was reviewed, so publishing again is refused until
 * `foliwake preview` made a new one; then it publishes.
 */
export async function assertNeedsReview(fake, cwd) {
  assert.equal(await lastPreview(cwd), REVIEWED);
  const before = fake.writes().length;
  const again = await publish(fake, { cwd });
  assert.equal(again.outcome.exit, 1, again.out);
  assert.match(again.err, /The preview changed since/);
  assert.equal(fake.writes().length, before, 'nothing was sent');

  const reviewed = { server: SERVER, site: SITE, siteRelease: fake.site.preview.id, commit: COMMIT, at: '' };
  await writeFile(path.join(cwd, '.foliwake', 'last-preview.json'), JSON.stringify(reviewed));
  const after = await publish(fake, { cwd });
  assert.equal(after.outcome.exit, 0, after.err);
  assert.deepEqual(fake.site.live.pages, fake.site.sources);
}
