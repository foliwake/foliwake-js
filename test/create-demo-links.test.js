// create-foliwake --template <demo>: the Markdown that links a left-out file, read with the engine's parser. A
// paragraph of its own that is only one link goes with the file, and every other byte stays. Every other link to it is
// a problem: the demo is refused, and no page with a dead link is written. Code is an example, not a link.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import { PACKAGE } from './helpers/create.js';

const { cut, withoutLinksTo } = await import(path.join(PACKAGE, 'dist/page-links.js'));

const LINK = '[Listen](audio/a.mp3)';
const leftOut = new Set(['content/audio/a.mp3']);

function edited(text, encoding = 'utf8') {
  const { bytes, problem } = withoutLinksTo({ path: 'content/page.md', bytes: Buffer.from(text, encoding) }, leftOut);
  return { text: bytes.toString(encoding), problem };
}

test('a paragraph that is only the link goes, with one blank line; every other byte stays', () => {
  const cases = [
    [`One.\n\n${LINK}\n\nTwo.\n`, 'One.\n\nTwo.\n'],
    [`One.\n\n${LINK}\n`, 'One.\n'],
    [`One.\n\n${LINK}`, 'One.\n'],
    [`${LINK}\n\nTwo.\n`, 'Two.\n'],
    [`One.\n\n${LINK}\n\n${LINK}\n`, 'One.\n'],
    [`One.\r\n\r\n${LINK}\r\n\r\nTwo.\r\n`, 'One.\r\n\r\nTwo.\r\n'],
    [`One.\r\r${LINK}\r\rTwo.\r`, 'One.\r\rTwo.\r'],
    [`One.  \n\n\n${LINK}\n\n\nTwo.  \n\n \n`, 'One.  \n\n\n\nTwo.  \n\n \n'],
    [`# One\n${LINK}\n***\n`, '# One\n***\n'],
    [`---\ntitle: One\n---\n\n${LINK}\n\nTwo.\n`, '---\ntitle: One\n---\n\nTwo.\n'],
    [`\uFEFFOne.\n\n${LINK}\n\nÉté.\n`, '\uFEFFOne.\n\nÉté.\n'],
    ['One.\n\n[Listen](../content/audio/a.mp3)\n\nTwo.', 'One.\n\nTwo.'],
    ['One.\n\n  [Listen *now*](<./audio/a.mp3> "title")\n\nTwo.', 'One.\n\nTwo.'],
    ['One.\n\n[Listen\nnow](\naudio&#47;a.mp3)\n\nTwo.', 'One.\n\nTwo.'],
  ];
  for (const [before, after] of cases) {
    assert.deepEqual(edited(before), { text: after, problem: undefined }, JSON.stringify(before));
  }
  const notUtf8 = `\xff\xa0\n\n${LINK}\n\n\xfe\n`;
  assert.equal(edited(notUtf8, 'latin1').text, '\xff\xa0\n\n\xfe\n');
});

test('any other link to a left-out file is a problem, and nothing is taken away', () => {
  const texts = [
    `See ${LINK}.`,
    'See [Listen](audio/a.mp3 "title").',
    'See [Listen](<audio/a.mp3>).',
    'See [Listen](audio&#47;a.mp3).',
    '[Listen](audio/a.mp3#t=10)',
    '[Listen](./more/../audio/a.mp3)',
    'See [Listen](audio\\/a.mp3).',
    'See [Listen](audio/a.mp3?x#t=10).',
    '![Listen](audio/a.mp3)',
    '[![Listen](play.png)](audio/a.mp3) and more',
    '[Listen][1]\n\n[1]: audio/a.mp3',
    '> [1]: <audio/a.mp3> "title"',
    `- ${LINK}`,
    `- item\n\n  ${LINK}`,
    `> ${LINK}`,
    `# ${LINK}`,
    `${LINK}\n===`,
    `${LINK} ${LINK}`,
    `One.\n${LINK}\n\nTwo.`,
    `| a | b |\n| - | - |\n| ${LINK} | x |`,
    `| a | b |\n| - | - |\n| \`x | ${LINK}\` |`,
    `\`\`\` not a fence \`\`\`\n\nSee ${LINK}.\n\n\`\`\`\ncode\n\`\`\``,
  ];
  for (const text of texts) {
    const said = edited(text);
    assert.match(said.problem ?? 'nothing', /^links content\/audio\/a\.mp3/, text);
    assert.equal(said.text, text);
  }
});

test('an address that does not say plainly which file is meant is a problem', () => {
  const escaped = ['audio/%61.mp3', 'other/%E2%9C%93.md', 'audio/%zz', '<audio\\\\a.mp3>'];
  const addresses = [...escaped, '<audio/a b.mp3>', '&#9;a.mp3'];
  for (const address of addresses) {
    for (const text of [`[Listen](${address})`, `See [Listen](${address}).`, `![Listen](${address})`]) {
      const said = edited(text);
      assert.match(said.problem ?? 'nothing', /^has the address ".*", which does not say plainly which file/, text);
      assert.equal(said.text, text);
    }
  }
});

test('navigation stays: pages beside this one, addresses of the site, other sites, and places in the page', () => {
  const addresses = [
    'audio', 'audio/', './audio', 'audio/news', 'audio/news#a', 'audio/b.mp3', '.', '..',
    '/audio', '/audio/news', '/audio/a.mp3', '/content/audio/a.mp3', '/%61', '//audio/a.mp3', '#audio', '?audio', '',
    'https://example.org/audio/a%20b.mp3', 'HTTPS:audio/a.mp3', 'mailto:audio@example.org', 'demo:audio/a.mp3',
  ];
  for (const address of addresses) {
    for (const text of [`One.\n\n[Audio](${address})\n\nTwo.\n`, `See [Audio](${address}).\n`]) {
      assert.deepEqual(edited(text), { text, problem: undefined });
    }
  }
});

test('a link whose place holds two other parts apart is a problem', () => {
  const texts = [`- item\n\n${LINK}\n\n    code\n`, `- one\n\n${LINK}\n\n- two\n`, `> one\n\n${LINK}\n> two\n`];
  for (const text of texts) {
    const said = edited(text);
    assert.match(said.problem ?? 'nothing', /^would read differently without its links/, text);
    assert.equal(said.text, text);
  }
});

test('raw HTML and front matter, whose links the parser does not read, are refused when in doubt', () => {
  assert.match(edited('<a href="audio/&#97;.mp3">x</a>').problem, /^has raw HTML/);
  assert.match(edited('<!-- a --> <img src="x.png"> <!-- b -->').problem, /^has raw HTML/);
  assert.match(edited('Text <b>bold</b>').problem, /^has raw HTML/);
  assert.equal(edited('<!-- a\n\nb --> <!-- c -->\n\nText').problem, undefined);
  assert.match(edited('---\nimage: ./audio/a.mp3\n---\n\nText').problem, /^names a\.mp3 in its front matter/);
  for (const image of ['./audio/%61.mp3', '"./audio/\\x61.mp3"', '"./audio/a.\\\n  mp3"']) {
    const said = edited(`---\ntitle: One\nimage: ${image}\n---\n\nText`);
    assert.match(said.problem ?? 'nothing', /^has a % or a \\ in its front matter/, image);
  }
});

test('what only looks like a link stays as it is: escaped text, code in every form, plain mentions', () => {
  const texts = [
    '[Listen\\](audio/a.mp3)\n',
    '\\[Listen](audio/a.mp3)\n',
    `\`${LINK}\`\n`,
    `    ${LINK}\n`,
    `\`\`\`md\n\n${LINK}\n\n\`\`\`\n`,
    `~~~\n\`\`\`\n\n${LINK}\n\n~~~\n`,
    `\`\`\`\`\n\`\`\`\n\n${LINK}\n\n\`\`\`\`\n`,
    `1. Step\n\n   \`\`\`sh\n   ${LINK}\n   \`\`\`\n`,
    `> \`\`\`\n> ${LINK}\n> \`\`\`\n`,
    `\`\`\`\nnever closed\n\n${LINK}\n`,
    'Run `play content/audio/a.mp3`, or content/audio/a.mp3.\n',
    '[Notes](audio-notes.md)\n\n[Away](https://example.org/audio/a.mp3)\n',
  ];
  for (const text of texts) assert.deepEqual(edited(text), { text, problem: undefined }, text);
  const script = { path: 'content/page.js', bytes: Buffer.from(LINK) };
  assert.equal(withoutLinksTo(script, leftOut).bytes, script.bytes);
});

/** The shortest of some runs, in milliseconds: what else the computer does only makes a run longer. */
function shortest(work) {
  const runs = Array.from({ length: 5 }, () => {
    const started = performance.now();
    work();
    return performance.now() - started;
  });
  return Math.min(...runs);
}

/** Eight times the input may take up to 30 times as long. Time that grows with the square would be 64 times. */
function assertGrowsWithSize(workOf, small) {
  const [few, many] = [workOf(small), workOf(small * 8)];
  shortest(few); // the first runs are slower
  const factor = shortest(many) / shortest(few);
  assert.ok(factor < 30, `eight times the input took ${factor.toFixed(1)} times as long`);
}

test('cutting many paragraphs out takes time with their number, not with its square', { timeout: 60_000 }, () => {
  const workOf = (count) => {
    const bytes = Buffer.from('link\n\n'.repeat(count));
    const at = (line) => ({ position: { start: { line }, end: { line } } });
    const paragraphs = Array.from({ length: count }, (_, index) => at(index * 2 + 1));
    return () => assert.equal(cut(bytes, paragraphs).length, 0);
  };
  assertGrowsWithSize(workOf, 10_000);
});

test('so does a page of many links, and one of many fences, closed or not', { timeout: 120_000 }, () => {
  const isLinked = /^links content\/audio\/a\.mp3/;
  const pages = [
    [`${LINK}\n\n`, 'One.\n', (said) => said.text === 'One.\n' && said.problem === undefined],
    ['~~~\n~~~\n', `\nSee ${LINK}.\n`, (said) => isLinked.test(said.problem)], // after the code: a link
    ['~~~ open\n', `\nSee ${LINK}.\n`, (said) => said.problem === undefined], // the rest of the page is code
  ];
  for (const [part, end, isRight] of pages) {
    const workOf = (count) => {
      const text = `${part.repeat(count)}${end}`;
      return () => assert.ok(isRight(edited(text)), part);
    };
    assertGrowsWithSize(workOf, 2_000);
  }
});

test('a Markdown file over 2 MiB is a problem, not a long wait', () => {
  assert.match(edited('a '.repeat(1024 * 1024 + 1)).problem, /^is larger than 2 MiB/);
});
