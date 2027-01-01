// The engine's own rules for robots.txt and for `languages` in site.yaml, as @foliwake/site-check has them: copies of
// the engine's modules (tools/site-formats-sync.mjs), never edited by hand, and what the check does with them.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';

import { checkCodeRelease } from '@foliwake/site-check';
import { CODE_ROOT_FILES, isCapturedInput } from '@foliwake/site-check/formats/layout';
import { parseSiteConfig } from '@foliwake/site-check/formats/site-config';
import { REGION_CODES } from '../packages/site-check/dist/engine-formats/language-codes.js';
import { problemText } from './helpers/site-check.js';
import { original, sha256 } from '../tools/indexed-file-sync.mjs';
import { FORMATS_DIR, MODULES, REWRITES, changedModules, readRecord } from '../tools/site-formats-sync.mjs';

test('the copied modules are the ones of the recorded engine commit, never edited by hand', () => {
  const record = readRecord();
  assert.match(record.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual([record.license, record.changes], ['Apache-2.0', REWRITES]);
  assert.deepEqual(Object.keys(record.modules), [...MODULES]);
  assert.deepEqual(readdirSync(FORMATS_DIR).sort(), [...MODULES]);
  const engineText = (file) => original(file, readFileSync(path.join(FORMATS_DIR, file), 'utf8'), REWRITES);
  for (const file of MODULES) assert.equal(sha256(engineText(file)), record.modules[file], file);
  const texts = MODULES.map((file) => [file, engineText(file)]);
  assert.deepEqual(changedModules({ texts }), []);
  texts[1][1] += '// changed';
  assert.deepEqual(changedModules({ texts }), [MODULES[1]]);
});

const LOADER = [
  "const codeBase = new URL('../', import.meta.url);",
  'const assetUrl = (name, ext) => new URL(`components/${name}/${name}.${ext}`, codeBase);',
  "export const load = (name) => import(assetUrl(name, 'js').href);",
  '',
].join('\n');
const SITE = {
  'scripts/components.js': LOADER,
  'styles/styles.css': 'body { margin: 0; }\n',
  'components/note/note.json': JSON.stringify({ fields: [{ name: 'text', type: 'text' }] }),
  'components/note/note.js': 'export default function init() {}\n',
};
const bytesOf = (body) => (typeof body === 'string' ? Buffer.from(body) : body);
const release = (more) => new Map(Object.entries({ ...SITE, ...more }).map(([file, body]) => [file, bytesOf(body)]));
const errorsOf = (result) => result.diagnostics.filter((d) => d.severity === 'error');

describe('robots.txt at the root of the site code', () => {
  test('it is a file of the code release, at the root only and by this exact name', async () => {
    assert.ok(CODE_ROOT_FILES.includes('robots.txt'));
    assert.ok(isCapturedInput('robots.txt'));
    for (const other of ['Robots.txt', 'robots.TXT', 'humans.txt', 'scripts/robots.txt', 'content/robots.txt']) {
      assert.equal(isCapturedInput(other), false, other);
    }
    const files = { 'robots.txt': 'User-agent: *\nDisallow: /drafts/\n', 'humans.txt': 'x\n' };
    const result = await checkCodeRelease(release(files));
    assert.deepEqual(errorsOf(result), []);
    assert.ok(result.captured.includes('robots.txt'));
    assert.equal(result.captured.includes('humans.txt'), false);
  });

  test('an empty file passes; one that is too long or no UTF-8 text is refused in the words of the engine', async () => {
    const refusedWith = async (bytes) => {
      const refused = errorsOf(await checkCodeRelease(release({ 'robots.txt': bytes })));
      return refused.map((d) => [d.code, d.file, d.line, d.message]);
    };
    assert.deepEqual(await refusedWith(Buffer.alloc(0)), []);
    assert.deepEqual(await refusedWith(Buffer.alloc(500 * 1024, 'a')), [], 'exactly the most that is read');
    const long = 'robots.txt has 512001 bytes; search engines read at most 512000';
    assert.deepEqual(await refusedWith(Buffer.alloc(500 * 1024 + 1, 'a')), [
      ['ROBOTS_FILE_INVALID', 'robots.txt', 1, long],
    ]);
    const binary = [['ROBOTS_FILE_INVALID', 'robots.txt', 1, 'robots.txt must be text in UTF-8']];
    assert.deepEqual(await refusedWith(Buffer.from([0x55, 0xff, 0xfe])), binary);
  });
});

const parse = (text) => parseSiteConfig(Buffer.from(text));
/** A hundred countries of the engine's list, for a hundred tags that differ. */
const REGIONS = REGION_CODES.split(' ').slice(0, 100);
const languages = (lines) => `version: 1\nlanguages:\n${lines}`;
const problemsOf = (text) => (parse(text).problems ?? []).map(problemText).join('\n');

describe('`languages` in site.yaml', () => {
  test('folders or endings with their tags in one spelling, and an optional default; no key: none', () => {
    const folders = parse(languages('  default: EN\n  folders: { /: en, /de: de, /uk: en-gb, /tw: ZH-hant }\n'));
    assert.deepEqual(folders.config.languages, {
      at: 'start',
      folders: [
        { folder: '/', audience: { tag: 'en', language: 'en', script: null } },
        { folder: '/de', audience: { tag: 'de', language: 'de', script: null } },
        { folder: '/uk', audience: { tag: 'en-GB', language: 'en', script: null } },
        { folder: '/tw', audience: { tag: 'zh-Hant', language: 'zh', script: 'Hant' } },
      ],
      default: 'en',
    });
    const endings = parse(languages('  endings:\n    /en: en\n    /ru: ru\n')).config.languages;
    assert.deepEqual(
      [endings.at, endings.default, endings.folders.map((one) => one.folder)],
      ['end', null, ['/en', '/ru']],
    );
    assert.equal(Object.hasOwn(parse('version: 1\n').config, 'languages'), false, 'no key: none');
    const hundred = Array.from({ length: 100 }, (_, i) => `    /f${i}: en-${REGIONS[i]}\n`).join('');
    assert.equal(parse(languages(`  folders:\n${hundred}`)).config.languages.folders.length, 100);
    const more = `${hundred}    /f100: de\n`;
    assert.match(problemsOf(languages(`  folders:\n${more}`)), /must name 2 to 100 paths, and names 101/);
  });

  test('the rules of the engine, each problem at its field', () => {
    const tag = 'must be a language with an optional script and country, such as de, zh-Hant or en-GB';
    const cases = [
      ['version: 1\nlanguages: en\n', /languages: must be a mapping with `folders` or `endings`, found /],
      [languages('  default: en\n'), /languages: names no `folders` and no `endings`: a mapping such as/],
      [
        languages('  folders: { /: en, /de: de }\n  endings: { /en: en, /ru: ru }\n'),
        /languages: has `folders` and `endings`; a site has its languages in one of the two places/,
      ],
      [
        languages('  folder: { /: en, /de: de }\n'),
        /languages: unknown key "folder"; allowed: default, folders, endings/,
      ],
      [languages('  folders: [/, /de]\n'), /languages\.folders: must be a mapping of paths to tags, found /],
      [languages('  folders: { /: en }\n'), /languages\.folders: must name 2 to 100 paths, and names 1/],
      [
        languages('  folders: { en: /, /de: de }\n'),
        /languages\.folders: "en" is no path: the path comes first and its tag second, as in `\/de: de`/,
      ],
      [languages('  folders: { /: en, /DE: de }\n'), /languages\.folders: "\/DE" is not a path of the site/],
      [languages('  folders: { /: en, /de: german }\n'), new RegExp(`languages\\.folders: the tag of /de ${tag}`)],
      [languages('  folders: { /: en, /xx: xx }\n'), /the tag of \/xx names no language: xx is not an ISO 639-1 code/],
      [
        languages('  folders: { /: en, /uk: en-UK }\n'),
        /the tag of \/uk names no country: UK is not an ISO 3166-1 code/,
      ],
      [
        languages('  folders: { /: en, /sr: sr-Latx }\n'),
        /the tag of \/sr names no script: Latx is not an ISO 15924 code/,
      ],
      [
        languages('  folders: { /: en, /uk: EN }\n'),
        /languages\.folders: \/ and \/uk are both for en; a tag is named once/,
      ],
      [languages('  endings: { /en: en }\n'), /languages\.endings: must name 2 to 100 paths, and names 1/],
      [
        languages('  default: fr\n  folders: { /: en, /de: de }\n'),
        /languages\.default: fr is none of the tags that the lines name/,
      ],
      [languages('  default: 7\n  folders: { /: en, /de: de }\n'), new RegExp(`languages\\.default: 7 ${tag}`)],
    ];
    for (const [text, expected] of cases) {
      assert.equal(parse(text).config, undefined, text);
      assert.match(problemsOf(text), expected, text);
    }
    const [problem] = parse(languages('  folders: { /: en, /uk: en-UK }\n')).problems;
    assert.deepEqual([problem.field, problem.line, problem.column], ['languages.folders', 3, 26]);
  });

  test('a release with such a site.yaml passes, and one with a wrong tag is refused at its line', async () => {
    const good = { 'site.yaml': languages('  folders: { /: en, /de: de }\n') };
    assert.deepEqual(errorsOf(await checkCodeRelease(release(good))), []);
    const bad = { 'site.yaml': languages('  folders:\n    /: en\n    /de: deutsch\n') };
    const [problem, ...more] = errorsOf(await checkCodeRelease(release(bad)));
    assert.deepEqual(
      [problem.code, problem.file, problem.line, problem.field],
      ['SITE_CONFIG_INVALID', 'site.yaml', 5, 'languages.folders'],
    );
    assert.deepEqual(more, []);
  });
});
