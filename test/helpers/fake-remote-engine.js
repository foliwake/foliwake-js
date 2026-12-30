// The engine's commands about encrypted copies in a helper of the fake Docker (fake-docker.js): `data backup-check`,
// `-send`, `-status` and `-fetch`, with their --json answers. `docker.bucket` is the bucket: its objects, and the
// record of the last good copy. A copy is "encrypted" as a text that names its recipients; a private key opens it when
// `docker.keys` has its public key.
import { readFileSync } from 'node:fs';

import { readArchive } from './fake-engine.js';

const STATE = '/tmp/backup-state.json';
const HOUR = 3_600_000;

export const isRemoteCommand = ({ args }) => /^backup-/.test(args[args.indexOf('data') + 1]);

const valueOf = (args, flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);

const answer = (value, code = 0) => ({ code, stdout: JSON.stringify(value, null, 2), stderr: '' });
const refusal = (message, warnings = []) =>
  answer({ error: { oclif: { exit: 1 }, message, name: 'Error' }, warnings }, 1);

/** As the engine: the words of a private key anywhere in the file, also in a comment, are refused. */
const PRIVATE_KEY = /AGE-SECRET-KEY-|AGE-PLUGIN-|PRIVATE KEY/i;

function settingsOf({ args, files }) {
  const text = files[valueOf(args, '--settings')].toString();
  if (PRIVATE_KEY.test(text)) throw new Error('backup.env holds a PRIVATE key');
  const lines = text.split('\n').filter((line) => line && !line.startsWith('#'));
  return Object.fromEntries(lines.map((line) => line.replace('FOLIWAKE_BACKUP_', '').split(/=(.*)/s)));
}

function check(docker, helper) {
  docker.checked = settingsOf(helper);
  const file = valueOf(helper.args, '--settings');
  if (docker.checkFails) return refusal(docker.checkFails.replace('<file>', file));
  const findings = [
    { kind: 'ok', text: 'A small encrypted object was uploaded in parts and read back.' },
    { kind: 'unknown', text: 'Lock: this key cannot see whether there is a rule.' },
  ];
  return answer({ findings, warnings: [findings[1].text] });
}

const encrypt = (bytes, { RECIPIENTS }) =>
  Buffer.from(JSON.stringify({ for: RECIPIENTS, body: bytes.toString('hex') }));

function send(docker, helper) {
  const { args, files } = helper;
  const settings = settingsOf(helper);
  const bytes = files[valueOf(args, '--from')];
  if (!readArchive(bytes)?.settings) return refusal('the archive holds the data alone');
  if (docker.sendFails) return refusal(docker.sendFails);
  const { bucket } = docker;
  const object = `${settings.INSTANCE}/daily/${bucket.objects.size + 1}.tar.gz.age`;
  bucket.objects.set(object, encrypt(bytes, settings));
  const copy = { object, bytes: bucket.objects.get(object).length, madeAt: new Date(docker.now()).toISOString() };
  bucket.record = { readBack: copy };
  // As the engine: what the state knew before is kept.
  const known = files[STATE] ? JSON.parse(files[STATE]) : { sent: [] };
  files[STATE] = JSON.stringify({ readBack: copy, sent: [...known.sent, object] });
  if (docker.recordFails) return refusal(docker.recordFails);
  return answer({ copy, monthly: null, warnings: docker.sendWarnings ?? [] });
}

function status(docker, { args, files }) {
  const isBucket = args.includes('--settings');
  const known = isBucket ? docker.bucket.record : files[STATE] && JSON.parse(files[STATE]);
  const readBack = known?.readBack ?? null;
  const maxAgeHours = Number(valueOf(args, '--max-age') ?? 30);
  const ageHours = readBack && Math.round((docker.now() - Date.parse(readBack.madeAt)) / HOUR);
  let verdict = readBack === null ? 'none' : ageHours > maxAgeHours ? 'old' : 'good';
  if (isBucket && readBack && !docker.bucket.objects.has(readBack.object)) verdict = 'gone';
  const said = { verdict, from: isBucket ? 'bucket' : 'state', maxAgeHours, ageHours, readBack, warnings: [] };
  return answer(said, verdict === 'good' ? 0 : 1);
}

/** The file of this computer that a helper has at `target` by a mount. */
function mountedAt({ args }, target) {
  const mounts = args.filter((_, i) => args[i - 1] === '--mount');
  return /source=([^,]*)/.exec(mounts.find((mount) => mount.includes(`target=${target}`)))[1];
}

function fetch(docker, helper) {
  const { args, files } = helper;
  const asked = args[args.indexOf('backup-fetch') + 1];
  const { record, objects } = docker.bucket;
  // As the engine: without a record of a good copy the newest one by its name.
  const object = asked === 'latest' ? (record?.readBack.object ?? [...objects.keys()].at(-1)) : asked;
  if (!docker.bucket.objects.has(object)) return refusal(`${object} is not in the bucket.`);
  const copy = JSON.parse(docker.bucket.objects.get(object));
  const identity = valueOf(args, '--identity');
  const publicKey = docker.keys.get(readFileSync(mountedAt(helper, identity), 'utf8'));
  if (!copy.for.split(',').includes(publicKey)) return refusal(`The private key ${identity} does not open the copy.`);
  files[valueOf(args, '--out')] = Buffer.from(copy.body, 'hex');
  const isAsRecorded = docker.bucket.record?.readBack.object === object ? true : null;
  return answer({ object, isDecrypted: true, isAsRecorded, warnings: [] });
}

const COMMANDS = { 'backup-check': check, 'backup-send': send, 'backup-status': status, 'backup-fetch': fetch };

export function runRemoteEngine(docker, helper) {
  docker.bucket ??= { objects: new Map(), record: null };
  docker.now ??= Date.now;
  // Whatever the command did, `answers` says what comes out of the helper.
  if (docker.answers) return docker.answers;
  try {
    return COMMANDS[helper.args[helper.args.indexOf('data') + 1]](docker, helper);
  } catch (error) {
    return refusal(error.message);
  }
}
