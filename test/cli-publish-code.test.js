// `foliwake publish` of a preview built with new site code (foliwake/foliwake#10): the decision (code not live,
// the question, --yes without --with-code refused) and the checks of the prepared release. The release itself:
// cli-publish-one-release.test.js.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { publishAdvice } from '../packages/cli/dist/project-preview.js';
import { codeChoice, codeQuestion, newCodeOf, refusalAdvice, waitingLine } from '../packages/cli/dist/publish-code.js';
import { preparedDifference, sourcesMoved } from '../packages/cli/dist/publish-one-release.js';

const REVIEWED = `sr_${'1'.repeat(32)}`;
const PREPARED = `sr_${'2'.repeat(32)}`;
const LIVE = `sr_${'3'.repeat(32)}`;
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
      waiting: false,
      live: { siteRelease: LIVE, code: LIVE_CODE },
      inputs: INPUTS,
      built: null,
    });
    assert.equal(newCodeOf(status(previewVersion({ prepared_for_code: undefined })), REVIEWED, null), null);
    assert.equal(newCodeOf(status(previewVersion(), NEW_CODE), REVIEWED, null), null);
    assert.equal(newCodeOf(status(), PREPARED, null), null);
    assert.equal(newCodeOf({ live: null, previewVersion: previewVersion() }, REVIEWED, null), null);
  });

  test('new code that a migration prepared waits in the preview; once it is live there is none', () => {
    const version = previewVersion({
      code_release: NEW_CODE,
      prepared_for_code: undefined,
      preview_update: 'migration',
      source_revision: `git:${COMMIT}`,
    });
    const waiting = newCodeOf(status(version), REVIEWED, null);
    assert.equal(waiting.code, NEW_CODE);
    assert.equal(waiting.commit, COMMIT);
    assert.equal(waiting.waiting, true);
    assert.equal(newCodeOf(status(version, NEW_CODE), REVIEWED, null), null);
    const choice = (flags) => codeChoice(waiting, flags);
    assert.equal(choice({ yes: true, withCode: false, terminal: false }), 'pages');
    assert.equal(choice({ yes: false, withCode: false, terminal: true }), 'pages');
    assert.equal(choice({ yes: true, withCode: true, terminal: false }), 'release');
    assert.equal(choice({ yes: false, withCode: true, terminal: true }), 'ask');
    const advice = publishAdvice(status(version), REVIEWED, COMMIT).join('\n');
    assert.match(advice, /publish --with-code` releases it together with the pages/);
    assert.match(advice, /`foliwake publish` publishes the pages alone, on the live code/);
    assert.doesNotMatch(advice, /Publishing it also releases/);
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

  test('preview says that publishing releases the new code, and names commands that work in this folder', () => {
    const lines = publishAdvice(status(), REVIEWED, COMMIT).join('\n');
    assert.match(lines, new RegExp(`new site code \\(${NEW_CODE}, commit ccccccc\\)`));
    assert.match(lines, /changes every page of the site/);
    assert.doesNotMatch(lines, /--expect/);
    const plain = publishAdvice(status(previewVersion({ prepared_for_code: undefined })), REVIEWED, COMMIT);
    assert.match(plain.join('\n'), /`foliwake publish`.*`foliwake publish content\/<file>\.md`/);
    assert.doesNotMatch(plain.join('\n'), /page-id|on the server/);
  });

  test('code that waits: the command that releases it names the pages that were chosen', () => {
    const chosen = { paths: ['content/a b.md'], pages: ['two'] };
    const every = waitingLine(NEW_CODE_OF_REVIEWED, { paths: [], pages: [] }, REVIEWED);
    assert.ok(every.includes(`\`foliwake publish --with-code --expect ${REVIEWED}\``), every);
    const some = waitingLine(NEW_CODE_OF_REVIEWED, chosen, REVIEWED);
    assert.ok(some.includes(`publish 'content/a b.md' --page two --with-code --expect ${REVIEWED}\``), some);
  });

  test('after a refusal: prepared-for code names the command that works, not "run preview again"', () => {
    const preparedFor = refusalAdvice({
      code: 'PUBLISH_PREVIEW_CHANGED',
      message: `Preview ${REVIEWED} was prepared for code ${NEW_CODE} (preview --code), but …`,
    });
    assert.match(preparedFor, /--yes --with-code/);
    assert.doesNotMatch(preparedFor, /foliwake preview/);
    const chosen = { paths: [], pages: ['two'] };
    const again = /Run `foliwake preview`, review it, then run `foliwake publish --page two`\./;
    for (const error of [
      { code: 'PUBLISH_CODE_CHANGED', message: '…' },
      { code: 'PUBLISH_PREVIEW_CHANGED', message: 'The preview changed' },
    ]) {
      assert.match(refusalAdvice(error, chosen, REVIEWED), again);
    }
    assert.equal(refusalAdvice({ code: 'PUBLISH_NOT_PREVIEWED', message: '…' }), null);
    assert.equal(refusalAdvice(null), null);
  });

  test('the prepared preview must hold the reviewed snapshots on the new code, for the live that was read', () => {
    const prepared = (overrides) =>
      previewVersion({
        site_release: PREPARED,
        code_release: NEW_CODE,
        prepared_for_code: undefined,
        preview_update: 'migration',
        ...overrides,
      });
    const difference = (current) => preparedDifference(current, PREPARED, NEW_CODE_OF_REVIEWED);
    assert.equal(difference(status(prepared())), null);
    assert.match(difference(status(prepared({ site_release: LIVE }))), /no longer/);
    assert.match(difference(status(prepared({ code_release: LIVE_CODE }))), /has code/);
    const otherInputs = { content: { ...INPUTS.content, snapshot: 'ss_2' } };
    assert.match(difference(status(prepared({ inputs: otherInputs }))), /other source snapshots/);
    const moved = { ...status(prepared()), live: { site_release: REVIEWED, code_release: LIVE_CODE } };
    assert.match(difference(moved), /Live changed/);
  });

  test('the sources must still select the reviewed snapshots before anything is released', () => {
    assert.equal(sourcesMoved([{ id: 'content', snapshot: 'ss_1' }], INPUTS), null);
    assert.match(sourcesMoved([{ id: 'content', snapshot: 'ss_2' }], INPUTS), /selects ss_2 now, not ss_1/);
    assert.match(sourcesMoved([], null), /not recorded/);
  });
});
