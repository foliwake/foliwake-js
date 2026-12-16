// What must be put right when Ctrl-C (or SIGTERM) ends a command: the progress line, a temporary file. The process
// still ends by the signal, as it does without this, so a shell or a script sees the same end.

const SIGNALS: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
const cleanups = new Set<() => void>();

function end(signal: NodeJS.Signals): void {
  for (const cleanup of [...cleanups].reverse()) cleanup();
  for (const each of SIGNALS) process.off(each, end);
  process.kill(process.pid, signal);
}

/** Runs `cleanup` (synchronous) when a signal ends the process, until the returned function is called. */
export function onInterrupt(cleanup: () => void): () => void {
  if (cleanups.size === 0) for (const each of SIGNALS) process.on(each, end);
  cleanups.add(cleanup);
  return () => {
    const isLast = cleanups.delete(cleanup) && cleanups.size === 0;
    if (isLast) for (const each of SIGNALS) process.off(each, end);
  };
}
