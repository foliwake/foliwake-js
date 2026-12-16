// create-foliwake: what a run says about the project it made: the report's lines about a demo, the Next steps, and
// printing both.
import type { Writable } from 'node:stream';

import type { DemoSource } from './demo.js';
import type { CreateAnswers } from './options.js';

/** The guide that every demo of the showroom has. */
const DEMO_GUIDE = 'HOW-IT-IS-MADE.md';

/** What a run did: enough for the report, and for a wrapper (the Foliwake CLI) to add its own steps. */
export interface CreateResult {
  /** 0 created; 1 created with a failed step, or refused by its own check (nothing written); 130 cancelled */
  status: number;
  /** false when nothing was written (cancelled, or the starters failed their check) */
  created: boolean;
  answers: (CreateAnswers & { target: string }) | null;
  /** the folder as the user should type it (`cd …`) */
  shown: string;
  /** the project's files (project paths) */
  files: string[];
  /** true when this run made the repository and its first commit */
  committed: boolean;
  /** the demo the project was made from; null for a built-in template */
  demo: DemoSource | null;
  /** the report: what was checked and created, the Git result, notes */
  report: string[];
  /** what to do by hand after a failed or skipped Git step (stderr) */
  help: string | null;
}

/** A path as a shell word (quoted only when needed). */
export function shellWord(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** `template minimal`, or `demo australia, foliwake-showroom 0ec9277`. */
export function templateWords(template: string, demo: DemoSource | null): string {
  if (!demo) return `template ${template}`;
  return `demo ${demo.name}, foliwake-showroom${demo.commit ? ` ${demo.commit.slice(0, 7)}` : ''}`;
}

/** What the demo left out, and its own note. */
export function demoLines({ leftOut, note }: DemoSource): string[] {
  const lines = leftOut.length > 0 ? [`Left out of your copy: ${leftOut.join(', ')}.`] : [];
  return note ? [...lines, `Note: ${note}`] : lines;
}

function demoSteps({ files }: CreateResult): string[] {
  const guide = `  ${DEMO_GUIDE}                   the guide: change something, then publish it`;
  return [
    '  foliwake dev --watch                the demo at http://127.0.0.1:3000/ (runs the engine in Docker)',
    '                                      no `foliwake` command yet? npm i -g foliwake',
    ...(files.includes(DEMO_GUIDE) ? [guide] : []),
  ];
}

/** The «Next» steps after a project is created. */
export function nextSteps(result: CreateResult): string[] {
  const steps = ['Next:'];
  if (result.shown !== '.') steps.push(`  cd ${shellWord(result.shown)}`);
  if (result.demo) return [...steps, ...demoSteps(result)];
  steps.push(
    '  npx @foliwake/site-check            re-check after every change; the platform runs the same checks',
    '  npm i -g foliwake                   the Foliwake CLI: local preview, sign-in, sites, keys',
    '  foliwake dev --watch                the local preview at http://127.0.0.1:3000/ (runs the engine in Docker)',
    '  Push the repository to GitHub and link this folder to your site with `foliwake connect` ' +
      '(README.md, "Connect to Foliwake"):',
    "    every branch gets a preview with the site's content; " +
      "a merge to main goes to the site's preview, then Release in the admin.",
  );
  if (result.answers?.storybook && !result.answers.install)
    steps.push('  npm install   (Storybook; `npm run stories` needs the Foliwake CLI)');
  return steps;
}

/** Prints the report (and the Next steps of a created project). */
export function printResult(result: CreateResult, io: { stdout: Writable; stderr: Writable }): void {
  const out = (text = '') => io.stdout.write(`${text}\n`);
  const err = (text = '') => io.stderr.write(`${text}\n`);
  if (!result.created) {
    for (const line of result.report) err(line);
    return;
  }
  out();
  for (const line of result.report) out(line);
  if (result.help) err(`The project files are complete and checked. ${result.help}`);
  out();
  for (const line of nextSteps(result)) out(line);
}
