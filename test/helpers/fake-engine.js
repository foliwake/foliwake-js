// What the engine does in a helper container of the fake Docker (fake-docker.js): `foliwake data backup` and `data
// restore`, on real .tar.gz files, with the data of a volume as one text. A new engine checks a whole archive before it
// changes anything; an older one knows the data alone, and deletes the present data first.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MANIFEST = '.backup-snapshots/foliwake-backup.json';
const INSTANCE = '.backup-snapshots/.instance';
const DATA = 'foliwake.config.json';

const tar = (args, cwd) =>
  execFileSync('tar', args, {
    cwd,
    env: { ...process.env, COPYFILE_DISABLE: '1' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });

function inFolder(work) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'foliwake-fake-engine-'));
  try {
    return work(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function writeFiles(root, files) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }
}

/** The bytes of an archive: the files about it come first, as an engine writes them. `settings`: null for version 1. */
export function archiveBytes({ data = 'archived data', image, settings = null }) {
  const about = { madeAt: '2026-12-01T10:00:00.000Z', engine: { version: '0.31.0', build: 'abc' }, image };
  const manifest = settings === null ? { version: 1, databases: [] } : { version: 2, ...about };
  return inFolder((root) => {
    writeFiles(root, { [MANIFEST]: JSON.stringify(manifest), [DATA]: data });
    if (settings !== null) writeFiles(path.join(root, INSTANCE), settings);
    tar(['-czf', 'a.tar.gz', MANIFEST, ...(settings === null ? [] : [INSTANCE]), DATA], root);
    return readFileSync(path.join(root, 'a.tar.gz'));
  });
}

/** The files below `folder`, by their relative names. */
function filesBelow(folder) {
  const entries = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  const names = entries.map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)));
  return Object.fromEntries(names.map((name) => [name, readFileSync(path.join(folder, name))]));
}

/** What is in an archive; null when it is none, or a damaged one. */
export function readArchive(bytes) {
  return inFolder((root) => {
    try {
      writeFileSync(path.join(root, 'a.tar.gz'), bytes);
      mkdirSync(path.join(root, 'out'));
      tar(['-xzf', 'a.tar.gz', '-C', 'out'], root);
      const out = path.join(root, 'out');
      const manifest = JSON.parse(readFileSync(path.join(out, MANIFEST), 'utf8'));
      const settings = manifest.version === 2 ? filesBelow(path.join(out, INSTANCE)) : null;
      return { manifest, settings, data: readFileSync(path.join(out, DATA), 'utf8') };
    } catch {
      return null;
    }
  });
}

const valueOf = (args, flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);

const volumeOf = (args) => valueOf(args, '-v')?.replace(/:\/data$/, '') ?? null;

function backup(docker, { args, files }) {
  const from = valueOf(args, '--instance');
  const settings = from && { '.env': files[`${from}/.env`], 'compose.yaml': files[`${from}/compose.yaml`] };
  const image = { ref: valueOf(args, '--image'), digest: valueOf(args, '--image-digest') };
  const data = docker.data.get(volumeOf(args)) ?? '';
  files[valueOf(args, '--out')] = archiveBytes({ data, image, settings });
  return null;
}

function restore(docker, { args, files }) {
  const volume = volumeOf(args);
  const isNew = docker.isNewEngine(args[args.indexOf('data') - 1]);
  const [replaces, settingsTo] = [args.includes('--replace'), valueOf(args, '--settings')];
  if (settingsTo && (replaces || !isNew)) return '--replace cannot also be provided when using --settings';
  if (docker.data.has(volume) && !replaces) return '/data is not empty';
  if (!isNew) docker.data.delete(volume);
  const archive = readArchive(files[valueOf(args, '--from')]);
  if (archive === null) return 'The backup is damaged';
  docker.data.set(volume, archive.data);
  if (settingsTo) for (const [name, text] of Object.entries(archive.settings)) files[`${settingsTo}/${name}`] = text;
  return null;
}

/** Runs the helper's command; what it says of a failure, or null. */
export function runEngine(docker, helper) {
  const command = helper.args.slice(helper.args.indexOf('data'))[1];
  return command === 'backup' ? backup(docker, helper) : restore(docker, helper);
}

/** `docker cp <helper>:<settings>/. <to>`: every file the restore put there. */
export function copyOutSettings(files, to) {
  const prefix = '/tmp/foliwake-settings/';
  const settings = Object.entries(files).filter(([name]) => name.startsWith(prefix));
  writeFiles(to, Object.fromEntries(settings.map(([name, content]) => [name.slice(prefix.length), content])));
}
