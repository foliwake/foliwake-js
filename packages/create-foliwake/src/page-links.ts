// create-foliwake: what leaving a file out means for the Markdown that links it. Foliwake refuses a page that links a
// missing file, so one form of link goes with the file: a paragraph of its own that is only that link, not inside a
// list, a quotation or a table, with a plain relative path. Navigation (`/page`, `https://…`, `#part`) is never
// touched. Any other link to the file is a problem, and the demo is refused; so is whatever leaves a doubt. The demos
// are ours, so a refusal too many costs a small edit there, and a wrong cut would cost a reader a page.
//
// The file is read with the engine's parser, set up as the engine does it for a page (its src/content/page.ts), so
// both agree on what is a link and what is code or plain text. The parser only says where things are: whole lines are
// cut out of the bytes, and nothing is written anew. The result is parsed again, and must be the same document
// without those paragraphs.
import path from 'node:path';

import type { Nodes, Root, RootContent } from 'mdast';
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table';
import { gfmTable } from 'micromark-extension-gfm-table';
import remarkFrontmatter from 'remark-frontmatter';
import remarkParse from 'remark-parse';
import { type Processor, unified } from 'unified';

import type { ProjectFile } from './files.js';

const MIB = 1024 * 1024;
const MAX_MARKDOWN_BYTES = 2 * MIB;

/**
 * The files that a copy does not get, each with its whole path. Folders are not in it: an address that only lies below
 * a left-out folder, such as `audio/news`, names no file of the demo. It is a page of the site.
 */
export type LeftOut = ReadonlySet<string>;

export interface PageWithoutLinks {
  bytes: Buffer;
  /** Why the page cannot be used without the files, to be read after its name (`links …`); nothing is cut then */
  problem: string | undefined;
}

/** GFM tables and no other extension, as in the engine. */
function tables(this: Processor): void {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(gfmTable());
  (data.fromMarkdownExtensions ??= []).push(gfmTableFromMarkdown());
}

const parser = unified().use(remarkParse).use(remarkFrontmatter, ['yaml']).use(tables).freeze();
const parse = (bytes: Buffer): Root => parser.parse(bytes.toString('utf8'));

function* nodesIn(node: Nodes): Generator<Nodes> {
  yield node;
  if (!('children' in node)) return;
  for (const child of node.children) yield* nodesIn(child);
}

/** Navigation and no file of the demo: a path of the site, a scheme, `//host`, a place in the page. */
const ELSEWHERE = /^(?:[a-z][a-z0-9+.-]*:|[/#?]|$)/i;
/** The only addresses whose link is ever cut out: `audio/a.mp3`, `./audio/a.mp3`, `../audio/a.mp3`. */
const PLAIN_FILE = /^(?:\.\/|(?:\.\.\/)+)?[\w@+-][\w.@+-]*(?:\/[\w@+-][\w.@+-]*)*$/;
/** Escapes and spaces: what a file is called then is for the engine to say. */
const UNCLEAR = /[%\\\s\p{Cc}]/u;

/** The file that a relative address leads to; undefined for any other address. */
function targetOf(address: string, page: string): string | undefined {
  if (ELSEWHERE.test(address)) return undefined;
  return path.posix.join(path.posix.dirname(page), address.replace(/[?#].*$/s, ''));
}

/** Whether raw HTML is nothing but comments. */
function isComment(html: string): boolean {
  const parts = html.split('-->');
  const rest = parts.pop() ?? '';
  return rest.trim() === '' && parts.every((part) => part.trimStart().startsWith('<!--'));
}

function addressProblem(address: string, page: string, leftOut: LeftOut): string | undefined {
  const target = targetOf(address, page);
  if (target === undefined) return undefined;
  if (UNCLEAR.test(address)) {
    return `has the address ${JSON.stringify(address)}, which does not say plainly which file it means`;
  }
  if (!leftOut.has(target)) return undefined;
  return `links ${target}, which is left out. Only a paragraph that is nothing but a plain link goes with the file`;
}

function frontMatterProblem(yaml: string, leftOut: LeftOut): string | undefined {
  const named = [...leftOut].map((file) => path.posix.basename(file)).find((name) => yaml.includes(name));
  if (named !== undefined) return `names ${named} in its front matter, and that file is left out`;
  return /[%\\]/.test(yaml) ? 'has a % or a \\ in its front matter, which can hide the name of a file' : undefined;
}

function nodeProblem(node: Nodes, page: string, leftOut: LeftOut): string | undefined {
  if ('url' in node) return addressProblem(node.url, page, leftOut);
  if (node.type === 'yaml') return frontMatterProblem(node.value, leftOut);
  if (node.type === 'html' && !isComment(node.value)) return 'has raw HTML, whose links are not read';
  return undefined;
}

/** What is wrong with the nodes that stay. */
function problemIn(nodes: readonly RootContent[], page: string, leftOut: LeftOut): string | undefined {
  for (const top of nodes) {
    for (const node of nodesIn(top)) {
      const problem = nodeProblem(node, page, leftOut);
      if (problem !== undefined) return problem;
    }
  }
  return undefined;
}

/** The lines of a text with their endings: CRLF, LF or CR, as Markdown counts them. */
const linesOf = (text: string): string[] => text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? [];
const isBlank = (line: string | undefined): boolean => line !== undefined && line.trim() === '';

/**
 * The bytes without the lines of these paragraphs, each with one blank line: the one below it, else the one above.
 * The paragraphs are in the order of the text, so one pass over the lines is enough.
 */
export function cut(bytes: Buffer, paragraphs: ReadonlyArray<Pick<RootContent, 'position'>>): Buffer {
  const lines = linesOf(bytes.toString('latin1')); // one character for each byte
  const kept: string[] = [];
  let next = 0;
  for (const { position } of paragraphs) {
    if (!position) throw new TypeError('the Markdown parser gave a paragraph without a position');
    for (; next < position.start.line - 1; next++) kept.push(lines[next]);
    next = position.end.line;
    if (isBlank(lines[next])) next += 1;
    else if (isBlank(kept.at(-1))) kept.pop();
  }
  for (; next < lines.length; next++) kept.push(lines[next]);
  return Buffer.from(kept.join(''), 'latin1');
}

/** The nodes as text, without their places. */
const shapeOf = (nodes: readonly RootContent[]): string =>
  JSON.stringify(nodes, (key, value: unknown) => (key === 'position' ? undefined : value));

/** A Markdown file without the paragraphs that only link a left-out file; any other file as it is. */
export function withoutLinksTo(file: ProjectFile, leftOut: LeftOut): PageWithoutLinks {
  const { bytes, path: page } = file;
  if (!page.endsWith('.md')) return { bytes, problem: undefined };
  if (bytes.length > MAX_MARKDOWN_BYTES) {
    return { bytes, problem: `is larger than ${MAX_MARKDOWN_BYTES / MIB} MiB, too large to look for links` };
  }
  const all = parse(bytes).children;
  const isOffer = (node: RootContent): boolean => {
    if (node.type !== 'paragraph' || node.children.length !== 1) return false;
    const [only] = node.children;
    if (only.type !== 'link' || !PLAIN_FILE.test(only.url)) return false;
    const target = targetOf(only.url, page);
    return target !== undefined && leftOut.has(target);
  };
  const offers = all.filter(isOffer);
  const stays = all.filter((node) => !isOffer(node));
  const problem = problemIn(stays, page, leftOut);
  if (problem !== undefined || offers.length === 0) return { bytes, problem };
  const without = cut(bytes, offers);
  if (shapeOf(parse(without).children) !== shapeOf(stays)) {
    return { bytes, problem: 'would read differently without its links to files that are left out' };
  }
  return { bytes: without, problem: undefined };
}
