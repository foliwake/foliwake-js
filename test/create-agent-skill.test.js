// Every new project gets the engine's agent skill for pages and blocks (`.agents/skills/foliwake-authoring/`) and
// an AGENTS.md that sends agents to it. The copy in create-foliwake is the engine's, taken by `pnpm skill:sync`
// (tools/agent-skill-sync.mjs); demos are in create-demo.test.js. Nothing here uses the network.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { FILES, SKILL_DIR, changedFiles, readRecord, sha256 } from '../tools/agent-skill-sync.mjs';
import { projectFiles, projectProblems, starters } from './helpers/create.js';

const PROJECT_SKILL = '.agents/skills/foliwake-authoring';
const vendored = (file) => readFileSync(path.join(SKILL_DIR, ...file.split('/')), 'utf8');
const textOf = (files, file) => files.find((each) => each.path === file)?.bytes.toString('utf8');

test('the vendored skill is the one of the recorded engine commit, never edited by hand', () => {
  const record = readRecord();
  assert.match(record.commit, /^[0-9a-f]{40}$/);
  assert.equal(record.source, `https://github.com/foliwake/foliwake/tree/${record.commit}/skills/foliwake-authoring`);
  assert.equal(record.license, 'Apache-2.0');
  assert.deepEqual(Object.keys(record.files), [...FILES]);
  const onDisk = readdirSync(SKILL_DIR, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(SKILL_DIR, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
  assert.deepEqual(onDisk.sort(), [...FILES].sort());
  for (const file of FILES) assert.equal(sha256(vendored(file)), record.files[file], file);
  assert.match(vendored('SKILL.md'), /^---\nname: foliwake-authoring\n/);
});

test('the check before a release names the files that the engine has changed', () => {
  const texts = FILES.map((file) => [file, vendored(file)]);
  assert.deepEqual(changedFiles({ texts }), []);
  texts[1][1] += '\nchanged';
  assert.deepEqual(changedFiles({ texts }), [FILES[1]]);
});

test('the package gives the skill as project files', async () => {
  const skill = await starters.agentSkillFiles();
  assert.deepEqual(
    skill.map(([file]) => file),
    FILES.map((file) => `${PROJECT_SKILL}/${file}`),
  );
  for (const [file, bytes] of skill) {
    assert.equal(bytes.toString('utf8'), vendored(file.slice(PROJECT_SKILL.length + 1)), file);
  }
});

for (const template of ['minimal', 'examples']) {
  for (const options of [{}, { react: true, storybook: true }]) {
    const name = `${template}${options.react ? ' with React and Storybook' : ''}`;
    test(`${name}: the skill, an AGENTS.md that sends agents to it, and clean checks`, async () => {
      const files = await projectFiles({ template, target: '/tmp/x', siteId: null, ...options });
      for (const file of FILES) assert.equal(textOf(files, `${PROJECT_SKILL}/${file}`), vendored(file), file);
      const agents = textOf(files, 'AGENTS.md');
      assert.match(agents, /^# Agents\n/);
      assert.match(agents, /\n## Foliwake pages and blocks\n/);
      assert.ok(agents.includes(`\`${PROJECT_SKILL}/SKILL.md\``), agents);
      assert.match(agents, /foliwake page check/);
      assert.deepEqual(await projectProblems(files), []);
    });
  }
}

test('the README of a project names AGENTS.md and the skill', async () => {
  const files = await projectFiles({ template: 'minimal', target: '/tmp/x', siteId: null });
  const readme = textOf(files, 'README.md');
  assert.match(readme, /\nAGENTS\.md +/);
  assert.match(readme, /\n\.agents\/skills\/ +/);
});
