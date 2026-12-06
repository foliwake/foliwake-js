// The id of a site a Foliwake server creates: the rule (the engine's `sites.create` rule, from
// @foliwake/core-contract), the id suggested for a folder name that does not fit, and how `foliwake create` uses
// them before anything is written (newSite).
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { after, describe, test } from 'node:test';

import { CREATED_SITE_ID_MAX, CREATED_SITE_ID_RULE, createdSiteIdProblem } from '@foliwake/core-contract';

import {
  CreateUsageError,
  KEY,
  createFoliwake,
  json,
  plainIO,
  runCreate,
  terminalIO,
  workspaces,
} from './helpers/create.js';

const { suggestSiteId } = createFoliwake;
const ws = workspaces(after);

/** Every answer but the folder's, so that a terminal asks only about the site id. */
const GIVEN = { template: 'minimal', react: false, storybook: false, git: false };

describe('the rule of a new site id', () => {
  test('valid: a letter first, lowercase letters, digits and single inner hyphens, at most 12', () => {
    for (const id of ['a', 'foli-test1', 'mysite', 'site2', 'abcdefghijkl', 'a-b-c-d-e-f1']) {
      assert.equal(createdSiteIdProblem(id), null, id);
    }
  });

  test('refused: too long, uppercase, a leading digit, double or outer hyphens, other characters', () => {
    const refused = ['foli-test1-site', 'abcdefghijklm', 'MySite', '1site', 'a--b', '-ab', 'ab-', 'my_site', ''];
    for (const id of refused) {
      const problem = createdSiteIdProblem(id);
      assert.ok(problem, `${id} is refused`);
      assert.ok(problem.includes(`"${id}"`), `${id}: the id is named`);
      assert.ok(problem.includes(CREATED_SITE_ID_RULE), `${id}: the rule is said`);
    }
  });

  test('the rule in one line, in the engine words; create-foliwake keeps no copy of its own', () => {
    assert.equal(CREATED_SITE_ID_MAX, 12);
    assert.match(CREATED_SITE_ID_RULE, /^Up to 12 characters: .* starts with a letter/);
    assert.equal(createFoliwake.CREATED_SITE_ID_RULE, undefined);
    assert.equal(createFoliwake.createdSiteIdProblem, undefined);
  });
});

describe('the suggested id', () => {
  test('cut at a hyphen boundary to at most 12 characters', () => {
    assert.equal(suggestSiteId('foli-test1-site'), 'foli-test1');
    assert.equal(suggestSiteId('my-great-website'), 'my-great');
  });

  test('lowercase, single hyphens, a letter first; one long word cut at 12; "site" when nothing is left', () => {
    assert.equal(suggestSiteId('MySite'), 'mysite');
    assert.equal(suggestSiteId('My Site__2'), 'my-site-2');
    assert.equal(suggestSiteId('a--b'), 'a-b');
    assert.equal(suggestSiteId('1site'), 'site');
    assert.equal(suggestSiteId('2024-docs'), 'docs');
    assert.equal(suggestSiteId('documentation1'), 'documentatio');
    assert.equal(suggestSiteId('123'), 'site');
    assert.equal(suggestSiteId('---'), 'site');
  });

  test('every suggestion is a valid id', () => {
    const names = [
      'foli-test1-site',
      'A_B_C_D_E_F_G_H',
      'x'.repeat(40),
      '9-lives-of-a-cat',
      'Über Seite',
      'a-bcdefghijklmnop',
    ];
    for (const name of names) {
      const suggestion = suggestSiteId(name);
      assert.equal(createdSiteIdProblem(suggestion), null, `${name} → ${suggestion}`);
    }
  });
});

describe('create with newSite (`foliwake create` before it offers to create the site)', () => {
  test('without a terminal, a folder name that does not fit is refused before anything is written', async () => {
    const w = await ws();
    const run = plainIO(w.cwd, w.env);
    const request = { folder: 'foli-test1-site', newSite: true, interactive: false };
    await assert.rejects(runCreate(request, run.io), (error) => {
      assert.ok(error instanceof CreateUsageError);
      assert.match(error.message, /The site id "foli-test1-site" cannot be used for a new site on a server/);
      assert.match(error.message, /pass --site foli-test1 \(or another valid id\)/);
      assert.match(error.message, /Nothing was written\./);
      return true;
    });
    assert.deepEqual(await readdir(w.cwd), [], 'no folder, no file');
  });

  test('without a terminal, --site lets a long folder name be: the folder keeps it, the site has the id', async () => {
    const w = await ws();
    const run = plainIO(w.cwd, w.env);
    const request = { folder: 'foli-test1-site', site: 'foli-test1', newSite: true, interactive: false, ...GIVEN };
    assert.equal(await runCreate(request, run.io), 0, run.err());
    const config = json(path.join(w.cwd, 'foli-test1-site', 'foliwake.config.json'));
    assert.equal(config.sites[0].id, 'foli-test1');
  });

  test('a --site that a server would refuse is refused with a suggestion, in a terminal too', async () => {
    const w = await ws();
    const term = terminalIO(w.cwd, w.env, []);
    const request = { folder: 'f', site: 'foli-test1-site', newSite: true, ...GIVEN };
    await assert.rejects(runCreate(request, term.io), /cannot be used for a new site.*Pass --site foli-test1/);
    assert.equal(term.answered(), 0, 'nothing asked');
    assert.ok(!existsSync(path.join(w.cwd, 'f')));
  });

  test('a folder name that fits is the site id, nothing asked', async () => {
    const w = await ws();
    const term = terminalIO(w.cwd, w.env, []);
    assert.equal(await runCreate({ folder: 'foli-test1', newSite: true, ...GIVEN }, term.io), 0, term.err());
    assert.doesNotMatch(term.screen(), /Site id/);
    assert.equal(json(path.join(w.cwd, 'foli-test1', 'foliwake.config.json')).sites[0].id, 'foli-test1');
  });

  test('in a terminal: the suggestion is offered with the rule, and Enter takes it', async () => {
    const w = await ws();
    const term = terminalIO(w.cwd, w.env, [[/Site id on the server/, KEY.enter]]);
    assert.equal(await runCreate({ folder: 'foli-test1-site', newSite: true, ...GIVEN }, term.io), 0, term.err());
    assert.equal(term.answered(), 1);
    assert.match(term.screen(), /"foli-test1-site" does not fit\)\. Up to 12 characters: lowercase letters/);
    assert.match(term.screen(), /foli-test1/);
    const target = path.join(w.cwd, 'foli-test1-site');
    assert.equal(json(path.join(target, 'foliwake.config.json')).sites[0].id, 'foli-test1');
  });

  test('in a terminal: another id can be typed instead; an invalid one is not accepted', async () => {
    const w = await ws();
    const term = terminalIO(w.cwd, w.env, [
      [/Site id on the server/, `Bad_Id${KEY.enter}`],
      [/cannot be used for a new site/, `${'\x7f'.repeat(6)}mine${KEY.enter}`],
    ]);
    assert.equal(await runCreate({ folder: 'foli-test1-site', newSite: true, ...GIVEN }, term.io), 0, term.err());
    assert.equal(term.answered(), 2);
    const target = path.join(w.cwd, 'foli-test1-site');
    assert.equal(json(path.join(target, 'foliwake.config.json')).sites[0].id, 'mine');
  });

  test('without newSite (npm create foliwake) a long folder name is the local site id, as before', async () => {
    const w = await ws();
    const run = plainIO(w.cwd, w.env);
    const request = { folder: 'foli-test1-site', interactive: false, ...GIVEN };
    assert.equal(await runCreate(request, run.io), 0, run.err());
    assert.equal(json(path.join(w.cwd, 'foli-test1-site', 'foliwake.config.json')).sites[0].id, 'foli-test1-site');
  });
});
