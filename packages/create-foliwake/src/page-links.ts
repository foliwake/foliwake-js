// create-foliwake: what leaving a file out means for the Markdown that links it. Foliwake refuses a page that links a
// missing file, so one form of link goes with the file. This is no Markdown parser; the rule is small on purpose:
//
//   - Taken away: a line that is only `[text](path)`, from its first column, with a blank line (or the end of the
//     file) on both sides. One of the blank lines goes with it. Every other byte stays, whatever the line endings.
//   - Not a link: what stands in fenced code (``` or ~~~, indented by at most three spaces, and closed).
//   - After a fence that is never closed it is unclear what is code: nothing is taken away there.
//   - Reported, so that the demo is refused: any other address of a left-out file after `](` or `]:`. That covers
//     titles, `<…>`, images, links inside a text, reference definitions, and examples in indented or inline code.
import path from 'node:path';

import type { ProjectFile } from './files.js';

const ONLY_A_LINK = /^\[[^[\]]+\]\(([^()\s<>]+)\)[ \t]*$/;
const ADDRESS = /\](?:\(|:)\s*<?([^\s<>()]+)/g;
const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
const BLANK = /^[ \t]*$/;

export interface PageWithoutLinks {
  bytes: Buffer;
  /** A left-out file that the text still links */
  stillLinked: string | undefined;
}

interface Line {
  /** Without its line ending */
  text: string;
  /** As in the file */
  raw: string;
  /** `unclear`: after a fence that is never closed */
  kind: 'text' | 'code' | 'unclear';
}

/** The line that closes the fenced code opened at `from`, or -1. */
function closingFence(texts: readonly string[], from: number, fence: string): number {
  const closes = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`);
  return texts.findIndex((text, at) => at > from && closes.test(text));
}

function linesOf(source: string): Line[] {
  const raws = source.split(/(?<=\n)/);
  const texts = raws.map((raw) => raw.replace(/\r?\n$/, ''));
  const lines: Line[] = texts.map((text, at) => ({ text, raw: raws[at], kind: 'text' }));
  for (let at = 0; at < lines.length; at++) {
    const fence = FENCE.exec(texts[at])?.[1];
    if (!fence) continue;
    const end = closingFence(texts, at, fence);
    const last = end === -1 ? lines.length - 1 : end;
    for (const line of lines.slice(at, last + 1)) line.kind = end === -1 ? 'unclear' : 'code';
    at = last;
  }
  return lines;
}

/** The file an address names: without `#…` and `?…`, with `\` and `%` escapes resolved. */
function plainAddress(address: string): string {
  const file = address.replace(/[?#].*$/, '').replace(/\\(.)/g, '$1');
  try {
    return decodeURIComponent(file);
  } catch {
    return file;
  }
}

/** The lines without those that only link a left-out file. */
function withoutOffers(lines: readonly Line[], isLeftOut: (address: string) => boolean): Line[] {
  const isBlank = (line: Line | undefined): boolean => line === undefined || BLANK.test(line.text);
  const kept: Line[] = [];
  for (let at = 0; at < lines.length; at++) {
    const address = lines[at].kind === 'text' ? ONLY_A_LINK.exec(lines[at].text)?.[1] : undefined;
    const isAlone = isBlank(lines[at - 1]) && isBlank(lines[at + 1]);
    if (address === undefined || !isAlone || !isLeftOut(address)) {
      kept.push(lines[at]);
      continue;
    }
    const isLast = at === lines.length - 1;
    if (isLast) kept.pop();
    at += 1; // the blank line below it
  }
  return kept;
}

function linkedAddress(lines: readonly Line[], isLeftOut: (address: string) => boolean): string | undefined {
  const text = lines.map((line) => (line.kind === 'code' ? '' : line.text)).join('\n');
  for (const [, address] of text.matchAll(ADDRESS)) {
    if (isLeftOut(address)) return address;
  }
  return undefined;
}

/** A Markdown file without the lines that only link a left-out file; any other file as it is. */
export function withoutLinksTo(file: ProjectFile, isLeftOut: (file: string) => boolean): PageWithoutLinks {
  if (!file.path.endsWith('.md')) return { bytes: file.bytes, stillLinked: undefined };
  const targetOf = (address: string): string => path.posix.join(path.posix.dirname(file.path), plainAddress(address));
  const leadsToLeftOut = (address: string): boolean => isLeftOut(targetOf(address));
  const source = file.bytes.toString('latin1'); // one character for each byte, so nothing changes on the way back
  const kept = withoutOffers(linesOf(source), leadsToLeftOut);
  const still = linkedAddress(kept, leadsToLeftOut);
  return {
    bytes: Buffer.from(kept.map((line) => line.raw).join(''), 'latin1'),
    stillLinked: still === undefined ? undefined : targetOf(still),
  };
}
