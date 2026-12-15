// create-foliwake: what leaving a file out means for the Markdown that links it. Foliwake refuses a page that links a
// missing file, so the line that offers a left-out file goes with it: a paragraph that is nothing but that link.
// A link in the middle of a text is not edited; it is reported, and the demo is refused.
import path from 'node:path';

import type { ProjectFile } from './files.js';

const ONLY_A_LINK = /^!?\[[^\]]*\]\(([^()\s]+)\)$/;
const ANY_LINK = /\]\(([^()\s]+)\)/g;

export interface PageWithoutLinks {
  bytes: Buffer;
  /** A left-out file that the text still links */
  stillLinked: string | undefined;
}

/** A Markdown file without the paragraphs that only link a left-out file; any other file as it is. */
export function withoutLinksTo(file: ProjectFile, isLeftOut: (file: string) => boolean): PageWithoutLinks {
  if (!file.path.endsWith('.md')) return { bytes: file.bytes, stillLinked: undefined };
  const targetOf = (link: string): string => path.posix.join(path.posix.dirname(file.path), link);
  const offersLeftOut = (paragraph: string): boolean => {
    const link = ONLY_A_LINK.exec(paragraph.trim())?.[1];
    return link !== undefined && isLeftOut(targetOf(link));
  };
  const paragraphs = file.bytes.toString('utf8').trimEnd().split('\n\n');
  const kept = paragraphs.filter((paragraph) => !offersLeftOut(paragraph));
  const text = `${kept.join('\n\n')}\n`;
  const links = [...text.matchAll(ANY_LINK)].map(([, link]) => targetOf(link));
  const isChanged = kept.length < paragraphs.length;
  return { bytes: isChanged ? Buffer.from(text) : file.bytes, stillLinked: links.find(isLeftOut) };
}
