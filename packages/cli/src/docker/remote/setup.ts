// `docker backup-setup`: asks for the bucket and the public keys, or takes them from the environment without a
// terminal, tries them with the engine's `backup-check`, and keeps them in `backup.env` when they work. A secret is
// never a flag and never printed, and a private key is never asked for: whoever breaks into this server must not be
// able to read the copies.
import { existsSync, renameSync } from 'node:fs';
import path from 'node:path';

import { askerOf } from '../asker.js';
import { ownImage } from '../backup.js';
import { DEFAULT_IMAGE } from '../compose-file.js';
import { type DockerContext, DockerUsageError } from '../context.js';
import type { HelperImage } from '../helper.js';
import { type Instance, dataVolume } from '../instance.js';
import { withStagingFolder } from '../restored-settings.js';
import { backupEnvFile, hasSettings, instanceDir } from '../settings-files.js';
import {
  BACKUP_KEYS,
  type BackupKey,
  type BackupValues,
  publicKeysIn,
  readBackupEnv,
  refusePrivateKeys,
  valueProblem,
  variableOf,
  writeBackupEnv,
} from './backup-env.js';
import { type Said, SETTINGS_IN_HELPER, askEngine, isObject, requireRemoteCopies } from './engine.js';
import { HOW_TO_UPDATE } from './send.js';
import { COMMAND } from '../../settings.js';

const HOW_TO_MAKE_KEYS = [
  'The copies are encrypted for public keys. Make two pairs of keys on ANOTHER computer, one of your own whose Docker',
  'runs on it, never on this server (without `--log-driver none` Docker could log the private key):',
  '  (umask 077; set -C; docker run --rm --log-driver none --entrypoint age-keygen \\',
  `    ${DEFAULT_IMAGE} > backup-key-1.txt)`,
  '  (the same for backup-key-2.txt; or with age 1.3 or newer: age-keygen -pq=false -o backup-key-1.txt)',
  'Each prints its public key, age1…: only these belong here. Keep the two files in two places. Whoever has one of',
  'them can read every copy; when both are lost, nobody can.',
];

const QUESTIONS: Record<BackupKey, string> = {
  ENDPOINT: 'Address of the S3 service, without the bucket (https://…)',
  REGION: 'Region (`auto` on R2)',
  BUCKET: 'Bucket, one of its own that no site is stored in',
  ACCESS_KEY_ID: 'Access key ID, of a key for this bucket alone',
  SECRET_ACCESS_KEY: 'Secret access key',
  RECIPIENTS: 'Public keys (age1…, with commas between them)',
  INSTANCE: 'Name of this server in the bucket (another one for each server that uses it)',
};

/** What is known before anybody is asked: the environment, then the present file, then the defaults. */
function knownValues(ctx: DockerContext, name: string, file: string): Partial<BackupValues> {
  const present = existsSync(file) ? readBackupEnv(file).values : {};
  const known: Partial<BackupValues> = { REGION: 'us-east-1', INSTANCE: name, ...present };
  for (const key of BACKUP_KEYS) {
    const given = ctx.env[variableOf(key)]?.trim();
    if (given) known[key] = given;
  }
  refusePrivateKeys(known, 'in the environment of this command');
  return known;
}

async function askSecret(ctx: DockerContext, known: string | undefined): Promise<string> {
  const kept = known === undefined ? '' : ' (empty: the one that is set)';
  const typed = await askerOf(ctx).secret(`${QUESTIONS.SECRET_ACCESS_KEY}${kept}`, { optional: known !== undefined });
  return typed.trim() || (known ?? '');
}

async function askValues(ctx: DockerContext, known: Partial<BackupValues>): Promise<Partial<BackupValues>> {
  const answers: Partial<BackupValues> = {};
  for (const key of BACKUP_KEYS) {
    if (key === 'RECIPIENTS') for (const line of HOW_TO_MAKE_KEYS) ctx.out(line);
    if (key === 'SECRET_ACCESS_KEY') {
      answers[key] = await askSecret(ctx, known[key]);
      continue;
    }
    const validate = (value: string): string | undefined => valueProblem(key, value.trim()) ?? undefined;
    answers[key] = (await askerOf(ctx).text(QUESTIONS[key], { initial: known[key], validate })).trim();
  }
  return answers;
}

/** The values, all of them right as far as it can be seen here. */
function checkedValues(values: Partial<BackupValues>): BackupValues {
  const wrong = BACKUP_KEYS.flatMap((key) => {
    const problem = valueProblem(key, values[key] ?? '');
    return problem === null ? [] : [{ key, line: `  ${variableOf(key)}: ${problem}.` }];
  });
  if (wrong.length === 0) {
    const all = values as BackupValues;
    return { ...all, RECIPIENTS: publicKeysIn(all.RECIPIENTS).join(',') };
  }
  const isAboutKeys = wrong.some(({ key }) => key === 'RECIPIENTS');
  throw new DockerUsageError(
    [
      'These settings of the bucket are missing or wrong, and nothing was changed (without a terminal they come from ' +
        'the environment of this command):',
      ...wrong.map(({ line }) => line),
      ...(isAboutKeys ? HOW_TO_MAKE_KEYS : []),
    ].join('\n'),
  );
}

interface Finding {
  kind: 'ok' | 'warning' | 'unknown';
  text: string;
}

const WORDS: Record<Finding['kind'], string> = { ok: 'ok     ', warning: 'WARNING', unknown: 'unknown' };

interface CheckAnswer {
  findings: Finding[];
}

const isFinding = (value: unknown): boolean =>
  isObject(value) && Object.hasOwn(WORDS, String(value.kind)) && typeof value.text === 'string';

const isCheckAnswer = ({ findings }: Said, code: number): boolean =>
  code === 0 && Array.isArray(findings) && findings.length > 0 && findings.every(isFinding);

/** Tries the settings; why they do not work, or null. The findings are printed. */
async function tryValues(
  ctx: DockerContext,
  instance: Instance,
  image: HelperImage,
  staged: string,
): Promise<string | null> {
  const { name, volumes } = instance;
  // With the data the engine sees which buckets the sites have. A volume that is not there would be made.
  const volume = volumes.find((each) => each.name === dataVolume(name)) ? dataVolume(name) : null;
  const request = {
    instance: name,
    image,
    volume,
    isOnline: true,
    args: ['backup-check', '--settings', SETTINGS_IN_HELPER, ...(volume === null ? [] : ['--data', '/data'])],
    files: [{ from: staged, to: SETTINGS_IN_HELPER }],
    stopped: () => 'The settings were not saved.',
  };
  const doing = 'Trying the bucket with a small encrypted object';
  const { answer, problem } = await askEngine<CheckAnswer>(ctx, request, { doing, accepts: isCheckAnswer });
  for (const { kind, text } of answer?.findings ?? []) ctx.out(`${WORDS[kind]}  ${text}`);
  return answer === null ? String(problem).replaceAll(staged, 'the settings') : null;
}

function tellSaved(ctx: DockerContext, name: string, file: string): void {
  ctx.out(`The settings are saved in ${file} (private: it holds the key of the bucket).`);
  ctx.out('Keep a copy of this file with your private keys: a new computer needs it. Next:');
  ctx.out(`  ${COMMAND} docker backup ${name} --to-remote   # the first copy`);
  ctx.out(`  ${COMMAND} docker backup-timer ${name}         # prints a timer for every night`);
}

/** `docker backup-setup [name]`, under the lock of the instance; exit 1 when a backup would fail with the settings. */
export async function runBackupSetup(ctx: DockerContext, instance: Instance): Promise<number> {
  const { name } = instance;
  if (!hasSettings(ctx.env, name)) {
    const dir = instanceDir(ctx.env, name);
    throw new DockerUsageError(`The settings of ${name} are not on this computer (${dir}): set it up where they are.`);
  }
  const image = await ownImage(ctx, instance);
  await requireRemoteCopies(ctx, image, HOW_TO_UPDATE(name));
  const file = backupEnvFile(ctx.env, name);
  const known = knownValues(ctx, name, file);
  const values = checkedValues(ctx.interactive ? await askValues(ctx, known) : known);
  return withStagingFolder(ctx.env, async (folder) => {
    const staged = path.join(folder, 'backup.env');
    writeBackupEnv(staged, values);
    const problem = await tryValues(ctx, instance, image, staged);
    if (problem !== null) {
      ctx.err(`A backup would fail: ${problem}`);
      ctx.err(`These settings were not saved${existsSync(file) ? `; ${file} is as it was` : ''}. Run this again.`);
      return 1;
    }
    renameSync(staged, file);
    tellSaved(ctx, name, file);
    return 0;
  });
}
