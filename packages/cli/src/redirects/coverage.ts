import type { CoreOutput } from '@foliwake/core-contract';
import { oneLine } from '../lib/plain-text.js';

type Coverage = NonNullable<CoreOutput<'redirects.check'>['problems'][number]['coverage']>;

/** Keep the examples short even when the old addresses contain very long segments. */
export function shortPath(value: string) {
  const path = oneLine(value);
  if (path.length <= 48) return path;
  return path.slice(0, 30) + '…' + path.slice(-17);
}

function pageCount({ pages, pagesAtLeast, candidatesChecked }: Coverage) {
  const count = (pagesAtLeast ? 'at least ' : '') + pages + (pages === 1 ? ' page' : ' pages');
  if (candidatesChecked === undefined) return count;
  const noun = candidatesChecked === 1 ? 'candidate' : 'candidates';
  return `${count} (${candidatesChecked} ${noun} checked)`;
}

function example(paths: string[]) {
  return paths.length ? ' (' + shortPath(paths[0]) + ')' : '';
}

function exceptions(c: Coverage) {
  const stay = c.pagesStaying === 1 ? 'page stays' : 'pages stay';
  const win = c.exactWins === 1 ? 'exact row wins' : 'exact rows win';
  return [
    c.pagesStaying + ' ' + stay + example(c.staying),
    c.exactWins + ' ' + win + example(c.exceptions),
    c.omitted + ' left out' + example(c.suppressed),
  ];
}

export function coverageLines(c: Coverage, label = '') {
  const lines = ['    ' + label + pageCount(c)];
  for (const { source, destination } of c.examples.slice(0, 2)) {
    const target = destination === null ? '410 Gone' : shortPath(destination);
    lines.push('      ' + shortPath(source) + ' → ' + target);
  }
  const details = exceptions(c);
  const summary = details.join(', ');
  const parts = summary.length <= 110 ? [summary] : details;
  for (const part of parts) lines.push('      ' + part);
  return lines;
}
