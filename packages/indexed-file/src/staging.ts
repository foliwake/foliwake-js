// The private folder a file is built in, next to its final place: the last step is one rename on the same disk, and
// nobody else can read a file that has not been checked. It is gone when the build ends, also by Ctrl-C.
import { mkdtempSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';

const SIGNALS = ['SIGINT', 'SIGTERM'] as const;
const folders = new Set<string>();

function onSignal(signal: NodeJS.Signals): void {
  // A program that handles the signal itself decides what happens; its build goes on or fails by itself.
  if (process.listenerCount(signal) > 1) return;
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  unwatch();
  process.kill(process.pid, signal);
}

const watch = (): void => SIGNALS.forEach((signal) => void process.on(signal, onSignal));
const unwatch = (): void => SIGNALS.forEach((signal) => void process.off(signal, onSignal));

/** Runs `work` with a staging folder for the file `out`, then removes the folder. */
export async function withStaging<T>(out: string, work: (folder: string) => Promise<T>): Promise<T> {
  // Made and noted without a pause: no signal can come between.
  const folder = mkdtempSync(path.join(path.dirname(out), `.${path.basename(out)}.staging-`));
  if (folders.size === 0) watch();
  folders.add(folder);
  try {
    return await work(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
    folders.delete(folder);
    if (folders.size === 0) unwatch();
  }
}
