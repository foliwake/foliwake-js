// create-foliwake --template <demo>: the Markdown that links a left-out file. One form goes with the file: a line of
// its own that is only `[text](path)`. Every other link to it is found and reported, so that the demo is refused and
// no page with a dead link is written. Fenced code is an example, not a link. All other bytes stay as they were.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import { PACKAGE } from './helpers/create.js';

const { withoutLinksTo } = await import(path.join(PACKAGE, 'dist/page-links.js'));

const LINK = '[Listen](audio/a.mp3)';
const isLeftOut = (file) => file.startsWith('content/audio/');

function edited(text, encoding = 'utf8') {
  const page = { path: 'content/page.md', bytes: Buffer.from(text, encoding) };
  const { bytes, stillLinked } = withoutLinksTo(page, isLeftOut);
  return { text: bytes.toString(encoding), stillLinked };
}

test('a line of its own goes, with one blank line; every other byte stays', () => {
  const cases = [
    [`One.\n\n${LINK}\n\nTwo.\n`, 'One.\n\nTwo.\n'],
    [`One.\n\n${LINK}\n`, 'One.\n'],
    [`One.\n\n${LINK}`, 'One.\n'],
    [`${LINK}\n\nTwo.\n`, 'Two.\n'],
    [`One.\n\n${LINK}\n\n${LINK}\n`, 'One.\n'],
    [`One.\r\n\r\n${LINK}\r\n\r\nTwo.\r\n`, 'One.\r\n\r\nTwo.\r\n'],
    [`One.  \n\n\n${LINK}\n\n\nTwo.  \n\n \n`, 'One.  \n\n\n\nTwo.  \n\n \n'],
    ['One.\n\n[Listen](./more/../audio/a.mp3)\n\nTwo.', 'One.\n\nTwo.'],
  ];
  for (const [before, after] of cases) {
    assert.deepEqual(edited(before), { text: after, stillLinked: undefined }, JSON.stringify(before));
  }
  const notUtf8 = `\xff\xa0\n\n${LINK}\n\n\xfe\n`;
  assert.equal(edited(notUtf8, 'latin1').text, '\xff\xa0\n\n\xfe\n');
});

test('every other form of a link to a left-out file is reported, and nothing is taken away', () => {
  const texts = [
    `See ${LINK}.`,
    'See [Listen](audio/a.mp3 "title").',
    '[Listen](audio/a.mp3 "title")',
    "[Listen](audio/a.mp3 'title')",
    '[Listen](<audio/a.mp3>)',
    '[Listen](\naudio/a.mp3)',
    'See [Listen](audio/%61.mp3).',
    'See [Listen](audio\\/a.mp3).',
    'See [Listen](audio/a.mp3#t=10).',
    '![Listen](audio/a.mp3)',
    '[![Listen](play.png)](audio/a.mp3)',
    '[Listen][1]\n\n[1]: audio/a.mp3',
    '> [1]: <audio/a.mp3> "title"',
    `- ${LINK}`,
    `One.\n${LINK}\n\nTwo.`,
    `${LINK}\n[Another](other.md)`,
    `    ${LINK}`,
    `- item\n\n    ${LINK}`,
    `\`${LINK}\``,
    `\`\`\`\nnever closed\n\n${LINK}`,
    `\`\`\` not a fence \`\`\`\n\nSee ${LINK}.\n\n\`\`\`\ncode\n\`\`\``,
  ];
  for (const text of texts) {
    const said = edited(text);
    assert.match(said.stillLinked ?? 'nothing', /^content\/audio\/a\.mp3/, text);
    assert.equal(said.text, text);
  }
});

test('fenced code is no link: neither changed nor reported', () => {
  const texts = [
    `\`\`\`md\n\n${LINK}\n\n\`\`\`\n`,
    `~~~\n\`\`\`\n\n${LINK}\n\n~~~\n`,
    `\`\`\`\`\n\`\`\`\n\n${LINK}\n\n\`\`\`\`\n`,
    `1. Step\n\n   \`\`\`sh\n   ${LINK}\n   \`\`\`\n`,
  ];
  for (const text of texts) assert.deepEqual(edited(text), { text, stillLinked: undefined }, text);
});

test('a long text of fences that never close is read in reasonable time', { timeout: 20_000 }, () => {
  const text = `${'~~~ open\n'.repeat(200_000)}\nSee ${LINK}.\n`;
  const started = performance.now();
  assert.equal(edited(text).stillLinked, 'content/audio/a.mp3');
  assert.ok(performance.now() - started < 5_000);
});

test('other links, plain mentions of the file and other kinds of file stay', () => {
  const text = `[Notes](audio-notes.md)\n\nRun \`play content/audio/a.mp3\`. [Away](https://example.org/audio/a.mp3)\n`;
  assert.deepEqual(edited(text), { text, stillLinked: undefined });
  const script = { path: 'content/page.js', bytes: Buffer.from(LINK) };
  assert.equal(withoutLinksTo(script, isLeftOut).bytes, script.bytes);
});
