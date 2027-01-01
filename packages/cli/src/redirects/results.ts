import type { CoreOutput } from '@foliwake/core-contract';
import { oneLine } from '../lib/plain-text.js';
import { shortPath } from './coverage.js';
import { countOf, location } from './display.js';

type Answer = CoreOutput<'redirects.testBatch'>['answers'][number];
type Response = Answer | { status: number; location: string | null };

function answerText(answer: Response, path: string) {
  const target = 'location' in answer ? answer.location : answer.destination;
  const match = 'match' in answer ? answer.match : undefined;
  const rule = match?.pattern ? shortPath(match.pattern) + ', ' : '';
  const from = match ? ` (${rule}${location(match.at)})` : '';
  return oneLine(`${answer.status} ${path}${target ? ' → ' + target : ''}${from}`);
}

/** Address tests report concrete matches. Only list and check know site-wide coverage. */
function matchedRules(answers: Response[], paths: string[]) {
  const groups = new Map<string, { count: number; examples: string[] }>();
  for (const [index, answer] of answers.entries()) {
    if (!('match' in answer) || !answer.match?.pattern) continue;
    const { pattern } = answer.match;
    const group = groups.get(pattern) ?? { count: 0, examples: [] };
    group.count++;
    if (group.examples.length < 2) {
      const path = shortPath(paths[index]);
      const target = answer.destination ? ' → ' + shortPath(answer.destination) : '';
      group.examples.push(`    ${answer.status} ${path}${target}`);
    }
    groups.set(pattern, group);
  }
  const lines: string[] = [];
  for (const [pattern, group] of [...groups].slice(0, 2)) {
    lines.push(`  ${shortPath(pattern)} matched ${countOf(group.count, 'address', 'addresses')}`, ...group.examples);
  }
  if (groups.size > 2) lines.push(`  ${groups.size} folder rules matched. Use --json for every answer.`);
  return lines;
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
  return [...lines, ...matchedRules(answers, paths), ...folders(missing)];
}

export function results(paths: string[], answers: Response[], file: boolean, exitCode: boolean) {
  const tested = paths.length === answers.length ? paths : paths.slice(0, answers.length);
  const missing = tested.filter((_, i) => answers[i].status === 404);
  const lines = () => (file ? summary(answers, tested, missing) : [answerText(answers[0], paths[0])]);
  const failed = answers.some(({ status }) => status >= 400 && status !== 404 && status !== 410);
  const warning =
    answers.length < paths.length ? `Only the first ${answers.length} of ${paths.length} addresses were tested.` : null;
  const exit = failed || answers.length < paths.length ? 1 : exitCode && missing.length ? 2 : 0;
  return { lines, missing, exit, warning };
}
