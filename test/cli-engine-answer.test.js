// What `page check --json` takes for an answer of the engine in Docker (packages/cli/src/dev/engine-answer.ts): a
// finished check or a refusal, whole and in agreement with the exit code. Anything else is none.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { engineAnswer } from '../packages/cli/dist/dev/engine-answer.js';

const PAGES = { pages: 1, errors: 0, warnings: 0, provisional: false, diagnostics: [] };
const DIAGNOSTIC = {
  code: 'CONTENT_FRONT_MATTER_MISSING',
  severity: 'error',
  file: 'content/bad.md',
  line: 1,
  column: 1,
  component: null,
  field: null,
  message: 'The file has no front matter.',
  fix: null,
};
const WARNING = { ...DIAGNOSTIC, severity: 'warning', component: 'note', field: 'text', fix: 'Add it.' };
const WARNED = { ...PAGES, warnings: 1, diagnostics: [WARNING] };
/** Changes that make a diagnostic none of the contract's, whatever the counts and the exit code say. */
const MALFORMED = [
  { code: undefined },
  { message: 5 },
  { file: undefined },
  { line: '1' },
  { column: -1 },
  { component: undefined },
  { component: {} },
  { field: undefined },
  { field: [] },
  { fix: undefined },
  { fix: 42 },
];
const broken = { ...PAGES, errors: 1, diagnostics: [DIAGNOSTIC] };
const error = { code: 'CONFIG_UNTRUSTED', message: 'not trusted' };

const read = (answer, exit) => engineAnswer(JSON.stringify(answer), exit);

test('a finished check and a refusal are passed on as they are; warnings are no reason to fail', () => {
  for (const [answer, exit] of [[PAGES, 0], [WARNED, 0], [broken, 1], [{ error }, 1]])
    assert.deepEqual(read(answer, exit), { answer });
});

test('anything else is no answer, and says why', () => {
  const unusable = [
    [{}, 0],
    [[], 0],
    [{ error }, 0],
    [{ error: {} }, 1],
    [broken, 0],
    [PAGES, 1],
    [{ ...PAGES, errors: '0' }, 0],
    [{ pages: 1, errors: 0 }, 0],
    // a result and a refusal at once
    [{ ...PAGES, error }, 0],
    [{ ...broken, error }, 1],
    // diagnostics that are none, or say something else than the counts
    [{ ...PAGES, diagnostics: [null] }, 0],
    [{ ...PAGES, diagnostics: [{ ...DIAGNOSTIC, severity: 'fatal' }] }, 0],
    ...MALFORMED.map((change) => [{ ...WARNED, diagnostics: [{ ...WARNING, ...change }] }, 0]),
    [{ ...PAGES, diagnostics: [DIAGNOSTIC] }, 0],
    [{ ...PAGES, errors: 1 }, 1],
    [{ ...PAGES, warnings: 1 }, 0],
    // refusals without a code, or with an exit code that the engine does not refuse with
    [{ error: { message: 'failed' } }, 1],
    [{ error }, 2],
    [{ error }, 42],
  ];
  for (const [answer, exit] of unusable) {
    const result = read(answer, exit);
    const what = `${JSON.stringify(answer)} with exit code ${exit}`;
    assert.equal(result.answer, undefined, what);
    assert.ok(result.reason, what);
  }
  for (const text of ['', 'fake', '{"pages": 1']) assert.equal(engineAnswer(text, 0).answer, undefined, text);
});
