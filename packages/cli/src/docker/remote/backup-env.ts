// `backup.env`: the bucket of an instance's encrypted copies, its key, and the public keys they are encrypted for. A
// private file (0600) beside the instance's .env, never in it: the server must not hold the key of its own backups, and
// no archive takes it along. The engine reads and checks it; here it is only written, and looked at for what this
// computer has to know. No message quotes a value of it.
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';

import { isLoopbackHost } from '../../settings.js';
import { DockerUsageError } from '../context.js';

const PREFIX = 'FOLIWAKE_BACKUP_';

export const BACKUP_KEYS = [
  'ENDPOINT',
  'REGION',
  'BUCKET',
  'ACCESS_KEY_ID',
  'SECRET_ACCESS_KEY',
  'RECIPIENTS',
  'INSTANCE',
] as const;

export type BackupKey = (typeof BACKUP_KEYS)[number];
export type BackupValues = Record<BackupKey, string>;

/** The name of a setting in the file, and in the environment of `docker backup-setup`. */
export const variableOf = (key: BackupKey): string => `${PREFIX}${key}`;

/** The engine refuses a file with the words that begin a private key, also in a comment: these lines avoid them. */
const HEADER = [
  '# The bucket of the encrypted copies of this instance, for `foliwake docker backup --to-remote`.',
  '# Keep a copy of it with the files that `age-keygen` made, and never one of those files here.',
];

export interface BackupEnv {
  file: string;
  values: Partial<BackupValues>;
}

/** Refuses Windows itself: its files have no such mode, so the key of the bucket would not be private there. */
export function checkPlatform(): void {
  if (process.platform !== 'win32') return;
  throw new DockerUsageError(
    'Encrypted copies do not work on Windows itself: the key of the bucket could not be kept private. Install and ' +
      'run `foliwake` inside WSL, where they do.',
  );
}

/** What a private key of `age` looks like, and one of another program. The engine refuses the same words. */
const PRIVATE_KEY = /AGE-SECRET-KEY-|AGE-PLUGIN-|PRIVATE KEY/i;

const PRIVATE_KEY_PROBLEM =
  'this is a PRIVATE key; only public keys (age1…) belong here. Do not use this pair any more, and make a new one on ' +
  'another computer: whoever can read this server may know it now';

/** Refuses a private key among values, wherever it is, before any of them is shown, written or copied. */
export function refusePrivateKeys(values: Partial<BackupValues>, where: string): void {
  const key = BACKUP_KEYS.find((each) => PRIVATE_KEY.test(values[each] ?? ''));
  if (key) throw new DockerUsageError(`${variableOf(key)} ${where}: ${PRIVATE_KEY_PROBLEM}. Nothing was changed.`);
}

/** Refuses a file that others can read, before it goes anywhere: it holds a key. */
function checkPrivate(file: string): void {
  const stats = statSync(file, { throwIfNoEntry: false });
  if (!stats?.isFile()) throw new DockerUsageError(`${file} is not there: it holds the settings of the bucket.`);
  if ((stats.mode & 0o077) === 0) return;
  throw new DockerUsageError(`${file} can be read by others, and it holds a key. Make it private: chmod 600 ${file}`);
}

/** Reads what the lines set; whether the file is right says the engine. */
export function readBackupEnv(file: string): BackupEnv {
  checkPlatform();
  checkPrivate(file);
  const text = readFileSync(file, 'utf8');
  if (PRIVATE_KEY.test(text)) throw new DockerUsageError(`${file}: ${PRIVATE_KEY_PROBLEM}. Take it out of the file.`);
  const values: Partial<BackupValues> = {};
  for (const line of text.split('\n')) {
    const at = line.indexOf('=');
    const key = BACKUP_KEYS.find((each) => variableOf(each) === line.slice(0, at).trim());
    if (key) values[key] = line.slice(at + 1).trim();
  }
  return { file, values };
}

/** Writes a new private file. */
export function writeBackupEnv(file: string, values: BackupValues): void {
  const lines = BACKUP_KEYS.map((key) => `${variableOf(key)}=${values[key]}`);
  writeFileSync(file, `${[...HEADER, ...lines].join('\n')}\n`, { mode: 0o600, flag: 'wx' });
}

/** Names the place that a state file is about: another bucket, or another name in it, has a state of its own. */
export function placeId({ ENDPOINT = '', BUCKET = '', INSTANCE = '' }: Partial<BackupValues>): string {
  return createHash('sha256').update([ENDPOINT, BUCKET, INSTANCE].join('\n')).digest('hex').slice(0, 16);
}

/** One word, as the engine takes a value: no space, no quote, no line break. */
const WORD = /^[\x21\x23-\x26\x28-\x7e]+$/;
const INSTANCE_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PUBLIC_KEY = /^age1[02-9ac-hj-np-z]{58}$/;

function endpointProblem(value: string): string | null {
  const form = 'write the address of the S3 service alone, such as https://s3.example.com, without the bucket';
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.pathname !== '/' || url.search || url.hash) return form;
  if (url.username || url.password) return form;
  if (!isLoopbackHost(url.host)) return null;
  return 'it is an address of this computer itself, which a container does not reach, and no place for a backup';
}

export const publicKeysIn = (value: string): string[] => [...new Set(value.split(/[\s,]+/).filter(Boolean))];

function recipientsProblem(value: string): string | null {
  const keys = publicKeysIn(value);
  const wrong = keys.findIndex((key) => !PUBLIC_KEY.test(key));
  if (keys.length > 0 && wrong === -1) return null;
  return `${keys.length === 0 ? 'none is given' : `number ${wrong + 1} is no public key (age1 and 58 characters)`}`;
}

/** What is wrong with a value, without the value; null: nothing that can be seen here. */
export function valueProblem(key: BackupKey, value: string): string | null {
  if (PRIVATE_KEY.test(value)) return PRIVATE_KEY_PROBLEM;
  if (key === 'RECIPIENTS') return recipientsProblem(value);
  if (value === '') return 'it is missing';
  if (!WORD.test(value)) return 'write it as one word, without quotes and spaces';
  if (key === 'ENDPOINT') return endpointProblem(value);
  if (key === 'INSTANCE' && !INSTANCE_NAME.test(value)) {
    return 'use 1 to 40 lowercase letters, digits and dashes, starting with a letter or digit';
  }
  return null;
}
