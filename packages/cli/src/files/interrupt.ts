// Who answers Ctrl-C (SIGINT), SIGTERM and SIGHUP (the terminal or the SSH connection is gone). Work that must put
// something right when a signal ends the command (the progress line, a temporary file) registers it here; work that
// Ctrl-C only cancels takes Ctrl-C here. When nobody is registered the process ends by the signal, as it does without
// this, so a shell or a script sees the same end.
//
// The listeners stay once they are installed. A signal that has arrived waits for the event loop, and Node drops it
// when its last listener is removed first: removed with each owner, a Ctrl-C just as one owner left was lost.
//
// A process that listens to the signal itself, a host of these commands or a server command, ends itself: here only the
// cleanups run then. Our listener is the first in line, so a `once` listener of the host is still counted.

const SIGNALS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const cleanups = new Set<() => void>();
const takers = new Set<() => void>();
let isListening = false;

function listen(): void {
  if (isListening) return;
  isListening = true;
  for (const each of SIGNALS) process.prependListener(each, answer);
}

function answer(signal: NodeJS.Signals): void {
  const hasHost = process.listenerCount(signal) > 1;
  const taker = signal === 'SIGINT' ? [...takers].at(-1) : undefined;
  if (taker !== undefined) return taker();
  for (const cleanup of [...cleanups].reverse()) cleanup();
  if (!hasHost) end(signal);
}

function end(signal: NodeJS.Signals): void {
  for (const each of SIGNALS) process.off(each, answer);
  isListening = false;
  process.kill(process.pid, signal);
}

function register(owners: Set<() => void>, owner: () => void): () => void {
  listen();
  owners.add(owner);
  return () => void owners.delete(owner);
}

/** Runs `cleanup` (synchronous) when a signal ends the process, until the returned function is called. */
export const onInterrupt = (cleanup: () => void): (() => void) => register(cleanups, cleanup);

/** Calls `taker` for Ctrl-C, which then does not end the process, until the returned function is called. */
export const takeInterrupt = (taker: () => void): (() => void) => register(takers, taker);

/** How many cleanups are registered (tests). */
export const cleanupCount = (): number => cleanups.size;
