// Which data files the pages of a folder link, for "unused" of `foliwake asset status`. The engine asks its Markdown
// parser (src/sources/data-helpers.ts `dataReferences`, foliwake/foliwake); this package has none, so the destinations
// of links and reference definitions are found in the text. It finds more than the parser, never less in ordinary
// Markdown: a link inside a code example counts, so a file is called unused only when no page names it as a link.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { pointedFormatOf } from './data-paths.js';
import { fileProblem } from './file-end.js';
import type { FolderFile } from './folder-scan.js';

/** `](<destination>)` or `](destination)`, with one level of balanced parentheses in it. */
const LINK = /\]\(\s*(?:<([^<>\n]*)>|((?:\\.|[^\s()\\]|\((?:\\.|[^\s()\\])*\))+))/g;
/** `[label]: <destination>` or `[label]: destination`. */
const DEFINITION = /^[ >]*\[[^\]\n]+\]:\s*(?:<([^<>\n]*)>|(\S+))/gm;
const ESCAPED = /\\([!-/:-@[-`{-~])/g;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** The destination as Markdown reads it: backslash escapes and `&amp;` undone. */
const written = (destination: string): string => destination.replace(ESCAPED, '$1').replaceAll('&amp;', '&');

function destinationsOf(markdown: string): string[] {
  const matches = [...markdown.matchAll(LINK), ...markdown.matchAll(DEFINITION)];
  return matches.map((match) => written(match[1] ?? match[2] ?? ''));
}

function decoded(reference: string): string | null {
  try {
    return decodeURIComponent(reference);
  } catch {
    return null;
  }
}

/** The folder-relative path a link of the page at `document` names, or null when it names no file of the folder. */
function linkedPath(document: string, reference: string): string | null {
  if (reference === '' || SCHEME.test(reference) || /^[/\\]|[?#\\]/.test(reference)) return null;
  const file = decoded(reference);
  if (file === null) return null;
  const resolved = path.posix.join(path.posix.dirname(document), file);
  return resolved === '..' || resolved.startsWith('../') ? null : resolved;
}

/** The data files that one page links. */
export function dataLinksOf(document: string, markdown: string): string[] {
  const paths = destinationsOf(markdown).map((reference) => linkedPath(document, reference));
  return paths.filter((file): file is string => file !== null && pointedFormatOf(file) !== null);
}

/** What the pages of a folder link: `isComplete` is false when a page could not be read. */
export interface PageLinks {
  linked: Set<string>;
  isComplete: boolean;
}

/** The data files that the pages among `files` link; a page that cannot be read gets a line in `problems`. */
export async function linkedPaths(files: readonly FolderFile[], problems: string[]): Promise<PageLinks> {
  const linked = new Set<string>();
  let isComplete = true;
  for (const file of files) {
    if (!file.path.endsWith('.md')) continue;
    try {
      for (const each of dataLinksOf(file.path, await readFile(file.absolute, 'utf8'))) linked.add(each);
    } catch (error) {
      problems.push(fileProblem(file.path, error));
      isComplete = false;
    }
  }
  return { linked, isComplete };
}
