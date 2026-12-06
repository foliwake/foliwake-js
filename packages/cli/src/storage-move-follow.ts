// Following a storage move: `sites.storageMove` is read every few seconds until the move ends, stops, fails
// or its run is found gone. The move goes on without the command: leaving the wait changes nothing.
import type { MoveView, StorageMoveAnswer } from './core-types.js';

/** How often a followed move is read. */
export const MOVE_POLL_MS = 2_000;

/** Progress is printed when the state or step changes, else at most this often. */
export const PROGRESS_EVERY_MS = 30_000;

const ENDED_STATES: readonly MoveView['state'][] = ['done', 'stopped', 'failed', 'cancelled'];

/** No move, an ended one, or one whose run is gone: nothing more happens without the owner. */
export function moveEnded(view: MoveView | null): boolean {
  return view === null || view.stalled || ENDED_STATES.includes(view.state);
}

export interface FollowOptions {
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Reads the move until it ends; `seen` gets every view read. Answers the last answer. */
export async function followMove(
  read: () => Promise<StorageMoveAnswer>,
  seen: (view: MoveView) => void,
  { pollMs = MOVE_POLL_MS, sleep = pause }: FollowOptions = {},
): Promise<StorageMoveAnswer> {
  for (;;) {
    const answer = await read();
    if (answer.move) seen(answer.move);
    if (moveEnded(answer.move)) return answer;
    await sleep(pollMs);
  }
}

/** Passes a view on when its state or step changed, or when the last one passed is older than PROGRESS_EVERY_MS. */
export function progressReporter(report: (view: MoveView) => void, now = Date.now): (view: MoveView) => void {
  let last: { key: string; at: number } | null = null;
  return (view) => {
    const key = `${view.state}/${view.step}`;
    if (last !== null && last.key === key && now() - last.at < PROGRESS_EVERY_MS) return;
    last = { key, at: now() };
    report(view);
  };
}
