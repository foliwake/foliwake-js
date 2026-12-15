// create-foliwake: what leaving a file out means for the Markdown that links it. Foliwake refuses a page that links a
// missing file, so one form of link goes with the file: a paragraph of its own that is only that link, not inside a
// list, a quotation or a table. Any other link to the file is a problem, and the demo is refused.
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

/** The files that a copy does not get. */
export interface LeftOut {
  has(file: string): boolean;
  /** Their names, without folders */
  names: readonly string[];
}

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

/** The file that an address of the page leads to. The parser has resolved escapes and entities already. */
function targetOf(address: string, page: string): string {
  const file = address.replace(/[?#].*$/s, '');
  const inFolder = (name: string): string => path.posix.join(path.posix.dirname(page), name);
  try {
    return inFolder(decodeURIComponent(file));
  } catch {
    return inFolder(file);
  }
}

/** Whether raw HTML is nothing but comments. */
function isComment(html: string): boolean {
  const parts = html.split('-->');
  const rest = parts.pop() ?? '';
  return rest.trim() === '' && parts.every((part) => part.trimStart().startsWith('<!--'));
}

/** What is wrong with the nodes that stay. */
function problemIn(nodes: readonly RootContent[], page: string, leftOut: LeftOut): string | undefined {
  for (const top of nodes) {
    for (const node of nodesIn(top)) {
      const target = 'url' in node ? targetOf(node.url, page) : undefined;
      if (target !== undefined && leftOut.has(target)) {
        return `links ${target}, which is left out. Only a paragraph that is nothing but the link goes with the file`;
      }
      if (node.type === 'html' && !isComment(node.value)) return 'has raw HTML, whose links are not read';
      const named = node.type === 'yaml' ? leftOut.names.find((name) => node.value.includes(name)) : undefined;
      if (named !== undefined) return `names ${named} in its front matter, and that file is left out`;
    }
  }
  return undefined;
}

/** The lines of a text with their endings: CRLF, LF or CR, as Markdown counts them. */
const linesOf = (text: string): string[] => text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? [];
const isBlank = (line: string | undefined): boolean => line !== undefined && line.trim() === '';

/** The bytes without the lines of these paragraphs, each with one blank line: the one below it, else the one above. */
function cut(bytes: Buffer, paragraphs: readonly RootContent[]): Buffer {
  const lines: Array<string | undefined> = linesOf(bytes.toString('latin1')); // one character for each byte
  for (const { position } of paragraphs) {
    if (!position) throw new TypeError('the Markdown parser gave a paragraph without a position');
    const first = position.start.line - 1;
    const below = position.end.line;
    lines.fill(undefined, first, below);
    let above = first - 1;
    while (above > 0 && lines[above] === undefined) above -= 1;
    if (isBlank(lines[below])) lines[below] = undefined;
    else if (isBlank(lines[above])) lines[above] = undefined;
  }
  return Buffer.from(lines.filter((line) => line !== undefined).join(''), 'latin1');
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
    return only.type === 'link' && leftOut.has(targetOf(only.url, page));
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
