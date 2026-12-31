import type { CoreOutput } from '@foliwake/core-contract';
import { oneLine } from '../lib/plain-text.js';
import { countOf, location } from './display.js';

type Answer = CoreOutput<'redirects.testBatch'>['answers'][number];
type Response = Answer | { status: number; location: string | null };

function answerText(answer: Response, path: string) {
  const target = 'location' in answer ? answer.location : answer.destination;
  const from = 'match' in answer && answer.match ? ` (${location(answer.match.at)})` : '';
  return oneLine(`${answer.status} ${path}${target ? ' → ' + target : ''}${from}`);
}

function folders(paths: string[]) {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const key = path.slice(0, path.lastIndexOf('/') + 1);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const ordered = [...counts].sort((a, b) => b[1] - a[1]);
  const lines = ordered.slice(0, 10).map(([folder, n]) => oneLine(`  ${folder}…  ${n}`));
  const rest = ordered.slice(10).reduce((sum, [, n]) => sum + n, 0);
  if (rest) lines.push(`  other folders  ${rest}`);
  return lines;
}

function summary(answers: Response[], paths: string[], missing: string[]) {
  let pages = 0;
  let redirects = 0;
  let gone = 0;
  for (const { status } of answers) {
    if (status >= 200 && status < 300) pages++;
    if (status >= 300 && status < 400) redirects++;
    if (status === 410) gone++;
  }
  const other = answers.length - pages - redirects - gone - missing.length;
  const repeated = paths.length - new Set(paths).size;
  const total = countOf(answers.length, 'address', 'addresses');
  const counts = `${total}, ${countOf(pages, 'page')}, ${countOf(redirects, 'redirect')}`;
  const lines = [`${counts}, ${gone} gone (410), ${missing.length} missing (404).`];
  if (other) lines.push(`${countOf(other, 'other response')}. Use --json for the individual answers.`);
  if (repeated) lines.push(`${countOf(repeated, 'repeated path')}.`);
  return [...lines, ...folders(missing)];
}

export function results(paths: string[], answers: Response[], file: boolean, exitCode: boolean) {
  const tested = paths.slice(0, answers.length);
  const missing = tested.filter((_, i) => answers[i].status === 404);
  const lines = file ? summary(answers, tested, missing) : [answerText(answers[0], paths[0])];
  const failed = answers.some(({ status }) => status >= 400 && status !== 404 && status !== 410);
  const warning =
    answers.length < paths.length ? `Only the first ${answers.length} of ${paths.length} addresses were tested.` : null;
  const exit = failed || answers.length < paths.length ? 1 : exitCode && missing.length ? 2 : 0;
  return { lines, missing, exit, warning };
}
