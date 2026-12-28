// Who answers Ctrl-C (SIGINT) and SIGTERM. Work that must put something right when a signal ends the command (the
// progress line, a temporary file) registers it here; work that Ctrl-C only cancels takes Ctrl-C here. When nobody is
// registered the process ends by the signal, as it does without this, so a shell or a script sees the same end.
//
// The listeners stay once they are installed. A signal that has arrived waits for the event loop, and Node drops it
// when its last listener is removed first: removed with each owner, a Ctrl-C just as one owner left was lost.

const SIGNALS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
const cleanups = new Set<() => void>();
const takers = new Set<() => void>();
let isListening = false;

function listen(): void {
  if (isListening) return;
  isListening = true;
  for (const each of SIGNALS) process.on(each, answer);
}

function answer(signal: NodeJS.Signals): void {
  const taker = signal === 'SIGINT' ? [...takers].at(-1) : undefined;
  if (taker !== undefined) return taker();
  // Nothing is registered here now, and somebody else listens (a server command): the signal is theirs.
  if (cleanups.size === 0 && process.listenerCount(signal) > 1) return;
  end(signal);
}

function end(signal: NodeJS.Signals): void {
  for (const cleanup of [...cleanups].reverse()) cleanup();
  cleanups.clear();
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
