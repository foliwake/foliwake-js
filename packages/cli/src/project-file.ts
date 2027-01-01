// The project file (`foliwake.config.json`) a new site takes its settings from. When the project's commit is sent, it
// is the file of that commit, so the site gets its code and its settings from one state; without code (`--no-code`, or
// a folder without a commit) it is the file in the folder.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { ConnectRefused } from './connect-choices.js';
import { COLLECTIONS_FOLDER, folderCollectionTexts, isCollectionFile } from './files/collection-tables.js';
import { CLI_NAME } from './typed-command.js';

export const PROJECT_FILE = `${CLI_NAME}.config.json`;

const run = promisify(execFile);

export type Json = Record<string, unknown>;

export const isObject = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** The project file as read: `file` null when there is none. */
export interface ProjectFile {
  file: Json | null;
  /** Where it was read, for messages: `foliwake.config.json of commit 1a2b3c4`. */
  from: string;
  /** The folder has a file that the commit lacks: its settings are not part of what is sent. */
  notCommitted: boolean;
  /** The folder's file differs from the one in the commit. */
  changed: boolean;
}

async function folderText(cwd: string): Promise<string | null> {
  try {
    return await readFile(path.join(cwd, PROJECT_FILE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** The text of the file in `commit` (the repository's top is `cwd`), or null when the commit has none. */
export async function committedText(cwd: string, commit: string, file = PROJECT_FILE): Promise<string | null> {
  const git = (args: string[]) => run('git', args, { cwd, maxBuffer: 16 << 20 });
  const { stdout: listed } = await git(['ls-tree', '--name-only', commit, '--', file]);
  if (listed.trim() === '') return null;
  return (await git(['show', `${commit}:${file}`])).stdout;
}

/**
 * The collection files (`collections/<name>.json`) of `commit`, or without one of the folder, by code path: the
 * collections the new site's code has, whose sources it must have.
 */
export async function readCollectionTexts(cwd: string, commit: string | null): Promise<Map<string, string>> {
  if (!commit) return folderCollectionTexts(cwd);
  const git = (args: string[]) => run('git', args, { cwd, maxBuffer: 16 << 20 });
  const { stdout } = await git(['ls-tree', commit, '--', `${COLLECTIONS_FOLDER}/`]);
  const blobs = stdout.split('\n').map((line) => /^\d+ blob \S+\t(.+)$/.exec(line)?.[1]);
  const files = blobs.filter((file): file is string => file !== undefined && isCollectionFile(file)).sort();
  const texts = new Map<string, string>();
  for (const file of files) texts.set(file, (await git(['show', `${commit}:${file}`])).stdout);
  return texts;
}

function parsed(text: string, from: string): Json {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ConnectRefused(`${from} is not valid JSON, so its settings cannot be read. Nothing was created.`);
  }
  if (isObject(value)) return value;
  throw new ConnectRefused(`${from} does not hold a JSON object. Nothing was created.`);
}

/** Reads the project file of `commit`, or without one the file in the folder. */
export async function readProjectFile(cwd: string, commit: string | null): Promise<ProjectFile> {
  const inFolder = await folderText(cwd);
  const from = commit ? `${PROJECT_FILE} of commit ${commit.slice(0, 7)}` : `${PROJECT_FILE} in this folder`;
  const text = commit ? await committedText(cwd, commit) : inFolder;
  return {
    file: text === null ? null : parsed(text, from),
    from,
    notCommitted: text === null && inFolder !== null,
    changed: text !== null && inFolder !== text,
  };
}
