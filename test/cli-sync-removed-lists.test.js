// `source sync` of an old sync whose long lists the server removed (`operation gc`): the number of pages comes from
// the counts that the server keeps, and the answer says that the lists are gone.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { syncLines } from '../packages/cli/dist/render/sync.js';

const outcome = (more) => ({
  site: 'my-site',
  source: 'content',
  plugin: 'local-markdown',
  mode: 'snapshot',
  accepted: true,
  code: null,
  message: 'ok',
  attempt: 1,
  snapshot: null,
  selected: null,
  items: [],
  diagnostics: [],
  problems: [],
  ...more,
});
const operation = (results, more = {}) => ({
  id: 'co_1',
  kind: 'sync',
  state: 'succeeded',
  result: { results },
  ...more,
});
const headOf = (results, more) => syncLines(operation(results, more), undefined, { dim: false })[0];

test('a sync without its lists counts its pages by `removedCounts`, for both outcomes', () => {
  const removedCounts = { items: 41 };
  assert.match(headOf([outcome({ status: 'selected', removedCounts })]), /new changes accepted \(41 page\(s\)\)/);
  assert.match(headOf([outcome({ status: 'unchanged', removedCounts })]), /no changes \(41 page\(s\)\)/);
  const empty = outcome({ status: 'unchanged', removedCounts: { items: 0 } });
  assert.match(headOf([empty]), /no changes \(0 page\(s\)\)/, 'it had none');
});

test('a sync with its lists counts them, as before: an older server, and every new sync', () => {
  const items = [{}, {}, {}];
  assert.match(headOf([outcome({ status: 'selected', items })]), /new changes accepted \(3 page\(s\)\)/);
});

test('the answer says since when the lists are gone, and nothing for a sync that has them', () => {
  const results = [outcome({ status: 'unchanged', removedCounts: { items: 41 } })];
  const at = '2027-01-01T10:00:00.000Z';
  const gone = syncLines(operation(results, { detailsRemovedAt: at }), undefined, { dim: false });
  assert.ok(gone.includes(`The lists of this sync were removed from the server on ${at}; its counts stay.`));
  const kept = syncLines(operation([outcome({ status: 'unchanged' })]), undefined, { dim: false });
  assert.equal(
    kept.some((line) => /lists of this sync/.test(line)),
    false,
  );
});
