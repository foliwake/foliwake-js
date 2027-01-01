// One command at a time changes an instance from this computer: a whole `update`, `backup`, `restore`, `configure` or
// `remove`, from its first look at the settings to its end. The lock is the operating system's (media/locked-file.ts):
// it ends with the process, however that ends, so a command that was killed never blocks the next one.
//
// It covers the settings folder of this person on this computer. Another computer, or another settings folder, that
// manages the same Docker engine does not see it: there only the engine's own lock of the data volume is left, which
// lets one backup or restore of the data run at a time.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { LockedFile } from '../media/locked-file.js';
import { type DockerContext, DockerUsageError } from './context.js';
import { type ChooseOptions, type Instance, chooseInstance } from './instance.js';
import { printable } from './runner.js';
import { instancesRoot } from './settings-files.js';

/** The locks this process holds. A lock that nothing refers to is closed with its object, while its work still runs. */
const held = new Set<LockedFile>();

/** Who holds the lock; only told, never trusted: whether it is held says the lock alone. */
interface Holder {
  pid: number;
  command: string;
  since: string;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The holder as it wrote itself down; null for none, or for one that was killed before the present one. */
function readHolder(file: string): Holder | null {
  try {
    const holder = JSON.parse(readFileSync(file, 'utf8')) as Holder;
    return Number.isInteger(holder.pid) && isAlive(holder.pid) ? holder : null;
  } catch {
    return null;
  }
}

function busy(name: string, holder: Holder | null): DockerUsageError {
  const who = holder
    ? printable(`\`foliwake docker ${holder.command}\` (process ${holder.pid}, since ${holder.since})`)
    : 'Another `foliwake docker` command';
  return new DockerUsageError(
    `${who} works on ${name} right now. This command changed nothing; run it again when that one is done.`,
  );
}

/** Runs `work` while no other command of this computer changes instance `name`; refuses at once when one does. */
export async function withInstanceLock<T>(
  ctx: DockerContext,
  name: string,
  command: string,
  work: () => Promise<T>,
): Promise<T> {
  const folder = path.join(instancesRoot(ctx.env), '.locks');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const holderFile = path.join(folder, `${name}.json`);
  const lock = await LockedFile.open(path.join(folder, `${name}.lock`), { make: true });
  if (!(lock instanceof LockedFile)) throw busy(name, readHolder(holderFile));
  held.add(lock);
  try {
    const holder: Holder = { pid: process.pid, command, since: new Date().toISOString() };
    writeFileSync(holderFile, `${JSON.stringify(holder)}\n`, { mode: 0o600 });
    return await work();
  } finally {
    rmSync(holderFile, { force: true });
    lock.close();
    held.delete(lock);
  }
}

/**
 * The instance a command changes, under its lock. It is chosen first, for its name, and looked up again when the lock
 * is held: what was read before may be from before another command.
 */
export async function onLockedInstance<T>(
  ctx: DockerContext,
  name: string | undefined,
  command: string,
  options: ChooseOptions,
  work: (instance: Instance) => Promise<T>,
): Promise<T> {
  const chosen = await chooseInstance(ctx, name, options);
  return withInstanceLock(ctx, chosen.name, command, async () => work(await chooseInstance(ctx, chosen.name, options)));
}
