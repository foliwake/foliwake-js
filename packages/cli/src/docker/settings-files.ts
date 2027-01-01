// The files of an instance on this computer: ~/.config/foliwake/docker/<name>/ (configDir(), the
// folder of the sign-ins; 0700) with compose.yaml (0644, variable names only) and .env (0600, every
// answer of `install`, secrets included). Not a project folder: no command looks at the current
// directory. In .env the CLI writes only its block (env-block.ts); the operator's lines are kept.
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fchmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { onInterrupt } from '../files/interrupt.js';
import { COMMAND, configDir } from '../settings.js';
import { type DockerContext, DockerUsageError } from './context.js';
import { type EnvFile, parseEnv, renderEnv } from './env-block.js';
import { ENV_KEYS } from './env-keys.js';
import { instanceNameProblem } from './instance.js';
import { printable } from './runner.js';

/** The folder with the settings folder of each instance. */
export const instancesRoot = (env: NodeJS.ProcessEnv): string => path.join(configDir(env), 'docker');

/**
 * The settings folder of instance `name`: one folder right in <config>/docker. Any other name is
 * refused, as every caller writes into this folder or removes it recursively.
 */
export function instanceDir(env: NodeJS.ProcessEnv, name: string): string {
  const root = instancesRoot(env);
  const dir = path.join(root, name);
  const problem = instanceNameProblem(name);
  if (problem || path.dirname(dir) !== root) {
    throw new DockerUsageError(problem ?? `"${printable(name)}" cannot name an instance.`);
  }
  return dir;
}

/** The backups that `docker backup` and `docker update` make lie here, in the settings folder; they are no settings. */
const BACKUPS = 'backups';

export const backupsDir = (env: NodeJS.ProcessEnv, name: string): string => path.join(instanceDir(env, name), BACKUPS);

/** The bucket of the encrypted copies, its key, and the public keys (remote/backup-env.ts). */
const BACKUP_ENV = 'backup.env';
/** What this computer knows about those copies (remote/state.ts, remote/local-archives.ts). */
const BACKUP_STATE = 'backup-state';
/** What stays when the settings of an instance go: its backups, and the way to those in the bucket. */
const KEPT: readonly string[] = [BACKUPS, BACKUP_ENV, BACKUP_STATE];

export const backupEnvFile = (env: NodeJS.ProcessEnv, name: string): string =>
  path.join(instanceDir(env, name), BACKUP_ENV);

export const backupStateDir = (env: NodeJS.ProcessEnv, name: string): string =>
  path.join(instanceDir(env, name), BACKUP_STATE);

const SETTINGS = ['.env', 'compose.yaml'] as const;

/** Whether this computer has settings of the instance; one of the two files is enough to be careful with them. */
export function hasSettings(env: NodeJS.ProcessEnv, name: string): boolean {
  const dir = instanceDir(env, name);
  return SETTINGS.some((file) => existsSync(path.join(dir, file)));
}

/** The .env of an instance, or null when this computer has no files for it. */
export async function readEnvFile(env: NodeJS.ProcessEnv, name: string): Promise<EnvFile | null> {
  try {
    const file = path.join(instanceDir(env, name), '.env');
    return parseEnv(await readFile(file, 'utf8'), file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

interface FileText {
  file: string;
  text: string;
  mode: number;
}

const filesOf = (dir: string, { env, compose }: FilesSnapshot): FileText[] => [
  { file: path.join(dir, '.env'), text: env, mode: 0o600 },
  { file: path.join(dir, 'compose.yaml'), text: compose, mode: 0o644 },
];

/**
 * Writes files as one change: each as a new temporary one with its mode, and none is renamed into place before all are
 * written. It is synchronous, so no signal is answered between them. A failure removes the files made here, no other.
 */
function writeTogether(files: readonly FileText[]): void {
  const made: string[] = [];
  const write = ({ file, text, mode }: FileText): string => {
    const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    const descriptor = openSync(temporary, 'wx', mode);
    made.push(temporary);
    try {
      writeFileSync(descriptor, text);
      fchmodSync(descriptor, mode);
    } finally {
      closeSync(descriptor);
    }
    return temporary;
  };
  try {
    const written = files.map((each) => ({ from: write(each), to: each.file }));
    for (const { from, to } of written) renameSync(from, to);
  } catch (error) {
    for (const temporary of made) rmSync(temporary, { force: true });
    throw error;
  }
}

/** Writes compose.yaml (0644) and .env (0600) into the instance folder (0700). */
export function writeInstanceFiles(
  env: NodeJS.ProcessEnv,
  name: string,
  files: { compose: string; env: EnvFile },
): string {
  const dir = instanceDir(env, name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  writeTogether(filesOf(dir, { compose: files.compose, env: renderEnv(files.env) }));
  return dir;
}

/**
 * Runs `work` on a private copy of new settings, beside the settings folders: what Compose makes of them is known
 * before they take the place of the present ones.
 */
export async function withStagedFiles<T>(
  env: NodeJS.ProcessEnv,
  files: { compose: string; env: EnvFile },
  work: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = mkdtempSync(path.join(instancesRoot(env), '.check-'));
  const remove = (): void => rmSync(dir, { recursive: true, force: true });
  const release = onInterrupt(remove);
  try {
    writeTogether(filesOf(dir, { compose: files.compose, env: renderEnv(files.env) }));
    return await work(dir);
  } finally {
    remove();
    release();
  }
}

/** The two files of an instance exactly as they are, to put back when a command fails. */
interface FilesSnapshot {
  compose: string;
  env: string;
}

/** What was there before a write: no folder (or one with backups alone), or both files exactly. */
type PreviousFiles = { kind: 'none' } | { kind: 'files'; snapshot: FilesSnapshot };

/** Whether the folder is not there, or holds nothing but what stays of an instance that was removed. */
function isWithoutSettings(dir: string): boolean {
  if (!lstatSync(dir, { throwIfNoEntry: false })) return true;
  const names = readdirSync(dir);
  return names.length > 0 && names.every((name) => KEPT.includes(name));
}

/**
 * The instance's files as they are, to put back if the coming write fails. Refuses (nothing is
 * changed) a folder whose files are missing or unreadable: they are never guessed, replaced or
 * deleted.
 */
async function previousFiles(env: NodeJS.ProcessEnv, name: string): Promise<PreviousFiles> {
  const dir = instanceDir(env, name);
  if (isWithoutSettings(dir)) return { kind: 'none' };
  const read = (file: string) =>
    readFile(path.join(dir, file), 'utf8').catch((error: NodeJS.ErrnoException) => {
      throw new DockerUsageError(
        `The settings of ${name} are incomplete: ${path.join(dir, file)} cannot be read (${error.code ?? 'error'}). ` +
          `Nothing was changed. Restore the file, or remove the instance (\`${COMMAND} docker remove ${name}\`) ` +
          `and install it again.`,
      );
    });
  return { kind: 'files', snapshot: { compose: await read('compose.yaml'), env: await read('.env') } };
}

/** Puts back what was there: the files byte for byte, or, when there were none, none. */
function undoWrite(env: NodeJS.ProcessEnv, name: string, previous: PreviousFiles): void {
  if (previous.kind === 'none') return removeSettings(instanceDir(env, name));
  const files = filesOf(instanceDir(env, name), previous.snapshot);
  writeTogether(files.filter(({ file, text }) => readFileSync(file, 'utf8') !== text));
}

/**
 * Runs `work`, which writes the instance's files (writeInstanceFiles, once or more) and does what they are for. When
 * it fails, or Ctrl-C or SIGTERM ends the process during it, what was there before comes back; after a signal that is
 * said. The undo is synchronous: a process that ends by a signal waits for nothing.
 */
export async function undoUnlessDone<T>(ctx: DockerContext, name: string, work: () => Promise<T>): Promise<T> {
  const previous = await previousFiles(ctx.env, name);
  const undo = (): boolean => {
    try {
      undoWrite(ctx.env, name, previous);
      return true;
    } catch (error) {
      ctx.err(`The settings of ${name} could not be put back: ${(error as Error).message}`);
      return false;
    }
  };
  const release = onInterrupt(() => {
    if (!undo()) return;
    ctx.err(previous.kind === 'files' ? `The settings of ${name} are as they were.` : 'Nothing was installed.');
  });
  try {
    return await work();
  } catch (error) {
    undo();
    throw error;
  } finally {
    release();
  }
}

/** What in a settings folder a person may still need: backups, and the settings of the copies in a bucket. */
function neededIn(dir: string): string[] {
  const backups = path.join(dir, BACKUPS);
  const hasBackups = existsSync(backups) && readdirSync(backups).length > 0;
  return [...(hasBackups ? [backups] : []), path.join(dir, BACKUP_ENV)].filter((place) => existsSync(place));
}

/** Removes all in a settings folder but what stays, and the folder when nothing in it is needed. */
function removeSettings(dir: string): void {
  const stats = lstatSync(dir, { throwIfNoEntry: false });
  if (!stats) return;
  const isKept = stats.isDirectory() && neededIn(dir).length > 0;
  if (!isKept) return rmSync(dir, { recursive: true, force: true });
  for (const name of readdirSync(dir)) {
    if (!KEPT.includes(name)) rmSync(path.join(dir, name), { recursive: true, force: true });
  }
}

/** What `docker remove` leaves of an instance on this computer. */
export interface KeptFiles {
  /** The folder of its backups; null: there are none. */
  backups: string | null;
  /** The settings of its copies in a bucket; null: there are none. */
  backupEnv: string | null;
}

/** Removes the settings of an instance; its backups stay, and the settings of its copies in a bucket. */
export async function removeInstanceFiles(env: NodeJS.ProcessEnv, name: string): Promise<KeptFiles> {
  const dir = instanceDir(env, name);
  removeSettings(dir);
  const isThere = (place: string): string | null => (existsSync(place) ? place : null);
  return { backups: isThere(path.join(dir, BACKUPS)), backupEnv: isThere(path.join(dir, BACKUP_ENV)) };
}

/** `docker compose` with the instance's files; the process environment without our keys, so .env wins. */
export function composeArgs(
  env: NodeJS.ProcessEnv,
  name: string,
  rest: readonly string[],
  dir = instanceDir(env, name),
): string[] {
  return [
    'compose',
    '-p',
    name,
    '-f',
    path.join(dir, 'compose.yaml'),
    '--env-file',
    path.join(dir, '.env'),
    '--project-directory',
    dir,
    ...rest,
  ];
}

/** The environment of a compose call: no managed key nor COMPOSE_* project setting from the shell. */
export function composeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    const managed = (ENV_KEYS as readonly string[]).includes(key) || key.startsWith('JAEGER_');
    const projectSetting = /^COMPOSE_(FILE|PROJECT_NAME|PROFILES|ENV_FILES|PATH_SEPARATOR)$/.test(key);
    if (managed || projectSetting) continue;
    result[key] = value;
  }
  return result;
}
